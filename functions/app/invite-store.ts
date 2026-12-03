import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { RuntimeSettings } from '../../src/shared/settings.js'
import {
  addrKey,
  blockByEmailKey,
  blockBySubKey,
  INDEX_NAME,
  inviteIndexKey,
  inviteKey,
  memberKey,
  type ItemKey,
  memberPartition,
  requestKey,
  slotKey,
} from '../../src/shared/table-keys.js'
import { searchText } from '../../src/shared/search.js'
import { DAY_MS } from '../../src/shared/time.js'
import type { DocSend } from './dynamo.js'
import type { IndexPageKey } from './index-cursor.js'
import { PAGE_ITEMS } from './link-store.js'
import { andFilters, queryBatch, searchFilter, type Filter } from './list-query.js'
import { memberMark, memberPut, type MemberItem, type TransactItem } from './member-store.js'
import type { AddrItem } from './request-store.js'

type InviteState = 'open' | 'accepted' | 'cancelled' | 'expired'
export interface InviteItem {
  inviteId: string
  inviterSub: string
  email?: string
  sentTo?: string
  addr: string
  slot?: string
  sentAt: string
  // Epoch milliseconds.
  expiresAt: number
  state: InviteState
  acceptedBy?: string
  ttl: number
}
export type SendResult =
  | { ok: true; invite: InviteItem }
  | {
      ok: false
      reason: 'no_slot' | 'address_refused' | 'already_member' | 'blocked' | 'inviter_not_allowed'
    }
type CancelResult = { ok: true } | { ok: false; reason: 'not_found' | 'not_open' }
type AcceptResult = { ok: true } | { ok: false; reason: 'invite_invalid' | 'already_member' }
type AcceptMember = Pick<
  MemberItem,
  'googleSub' | 'email' | 'emailNorm' | 'name' | 'picture' | 'profileAt'
>
interface SendInput {
  inviterSub: string
  isAdmin: boolean
  slots: number
  inviteId: string
  emailNorm: string
  sentTo: string
  addr: string
  now: number
}

export interface InviteStore {
  send(input: SendInput): Promise<SendResult>
  // System only: called when the sender is blocked or deletes their account.
  close(inviteId: string, now: number): Promise<CancelResult>
  expire(inviteId: string, now: number): Promise<CancelResult>
  withdraw(inviteId: string): Promise<void>
  // memoryFrom starts the address memory; without it the claim is released with no memory.
  releaseAddress(addr: string, inviteId: string, memoryFrom?: number): Promise<void>
  accept(
    invite: InviteItem,
    member: AcceptMember,
    now: number,
    inviterCheck: boolean,
  ): Promise<AcceptResult>
  get(inviteId: string): Promise<InviteItem | undefined>
  // Without options: one raw page. With options: a filtered batch.
  listByInviter(
    sub: string,
    startKey?: IndexPageKey,
    options?: InviteListOptions,
  ): Promise<{ invites: InviteItem[]; nextKey?: IndexPageKey }>
  counts(sub: string, slots: number, now: number): Promise<{ pending: number; available: number }>
}

export interface InviteListOptions {
  state?: 'waiting' | 'accepted' | 'expired'
  q?: string
  // Epoch milliseconds.
  now: number
}

const INVITE_KEY_NAMES = ['pk', 'sk', 'gsi1pk', 'gsi1sk'] as const

function stateFilter(options: InviteListOptions): Filter | undefined {
  const names = { '#st': 'state' }
  switch (options.state) {
    case 'waiting':
      return {
        expression: '#st = :open AND expiresAt > :now',
        names,
        values: { ':open': 'open', ':now': options.now },
      }
    case 'accepted':
      return { expression: '#st = :accepted', names, values: { ':accepted': 'accepted' } }
    case 'expired':
      return {
        expression: '#st = :expired OR (#st = :open AND expiresAt <= :now)',
        names,
        values: { ':expired': 'expired', ':open': 'open', ':now': options.now },
      }
    default:
      return undefined
  }
}

interface SlotItem {
  sk: string
  inviteId?: string
  expiresAt?: number
}

const KEY_ATTRIBUTES = ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'search']
const SLOT_PREFIX = 'SLOT#'
const INVITE_TTL_GRACE_S = 30 * 86_400

function toInvite(item: Record<string, unknown>): InviteItem {
  const invite = { ...item }
  for (const name of KEY_ATTRIBUTES) delete invite[name]
  return invite as unknown as InviteItem
}

export function inviteSearchFields(invite: Pick<InviteItem, 'sentTo' | 'email'>): {
  search: string
} {
  return { search: searchText(invite.sentTo ?? invite.email) }
}

function slotBusy(item: SlotItem, now: number): boolean {
  return item.inviteId !== undefined && (item.expiresAt ?? 0) > now
}

function slotLabel(slot: number): string {
  return String(slot).padStart(2, '0')
}

// Indexes of every item that failed its condition; anything else is rethrown.
function failedItems(error: unknown): number[] {
  if (!(error instanceof TransactionCanceledException)) throw error
  const failed = (error.CancellationReasons ?? []).flatMap((reason, index) =>
    reason.Code === 'ConditionalCheckFailed' ? [index] : [],
  )
  if (failed.length === 0) throw error
  return failed
}

// Index of the first item that failed its condition; anything else is rethrown.
function cancelledAt(error: unknown): number {
  if (!(error instanceof TransactionCanceledException)) throw error
  const index = (error.CancellationReasons ?? []).findIndex(
    (reason) => reason.Code === 'ConditionalCheckFailed',
  )
  if (index === -1) throw error
  return index
}

export function dynamoInviteStore(
  tableName: string,
  send: DocSend,
  settings: RuntimeSettings,
): InviteStore {
  async function readSlots(sub: string): Promise<SlotItem[]> {
    const out = await send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :slot)',
        ExpressionAttributeValues: { ':pk': memberPartition(sub), ':slot': SLOT_PREFIX },
        ConsistentRead: true,
      }),
    )
    return (out.Items ?? []) as unknown as SlotItem[]
  }

  async function firstFreeSlot(sub: string, slots: number, now: number) {
    const items = await readSlots(sub)
    for (let n = 0; n < slots; n++) {
      const item = items.find((slot) => slot.sk === `${SLOT_PREFIX}${slotLabel(n)}`)
      if (!item || !slotBusy(item, now)) return n
    }
    return undefined
  }

  async function getAddr(addr: string): Promise<AddrItem | undefined> {
    const out = await send(
      new GetCommand({ TableName: tableName, Key: addrKey(addr), ConsistentRead: true }),
    )
    return out.Item
  }

  function newInvite(input: SendInput, slot: number | undefined): InviteItem {
    const expiresAt = input.now + settings.limits.inviteExpiryDays * DAY_MS
    return {
      inviteId: input.inviteId,
      inviterSub: input.inviterSub,
      email: input.emailNorm,
      sentTo: input.sentTo,
      addr: input.addr,
      ...(slot === undefined ? {} : { slot: slotLabel(slot) }),
      sentAt: new Date(input.now).toISOString(),
      expiresAt,
      state: 'open',
      ttl: Math.ceil(expiresAt / 1000) + INVITE_TTL_GRACE_S,
    }
  }

  function invitePut(invite: InviteItem): TransactItem {
    return {
      Put: {
        TableName: tableName,
        Item: {
          ...inviteKey(invite.inviteId),
          ...inviteIndexKey(invite.inviterSub, invite.sentAt, invite.inviteId),
          ...invite,
          ...inviteSearchFields(invite),
        },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    }
  }

  function absentCheck(key: ItemKey): TransactItem {
    return {
      ConditionCheck: {
        TableName: tableName,
        Key: key,
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    }
  }

  function blockCheck(emailNorm: string): TransactItem {
    return absentCheck(blockByEmailKey(emailNorm))
  }

  function addrClaim(
    addr: string,
    invite: InviteItem,
    ttl: number,
    condition: string,
    now: number,
    memoryUntil?: number,
  ): TransactItem {
    const remember = memoryUntil === undefined ? '' : ', memoryUntil = :mem'
    return {
      Update: {
        TableName: tableName,
        Key: addrKey(addr),
        UpdateExpression: `SET liveInvite = :id, liveInviteUntil = :exp, #ttl = :ttl${remember}`,
        ConditionExpression: condition,
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: {
          ':id': invite.inviteId,
          ':exp': invite.expiresAt,
          ':ttl': ttl,
          ':now': now,
          ...(memoryUntil === undefined ? {} : { ':mem': memoryUntil }),
        },
      },
    }
  }

  function slotRelease(invite: InviteItem): TransactItem {
    return {
      Update: {
        TableName: tableName,
        Key: slotKey(invite.inviterSub, Number(invite.slot)),
        UpdateExpression: 'REMOVE inviteId, expiresAt',
        ConditionExpression: 'inviteId = :id',
        ExpressionAttributeValues: { ':id': invite.inviteId },
      },
    }
  }

  function holdsSlot(invite: InviteItem, now: number): boolean {
    return invite.slot !== undefined && invite.expiresAt > now
  }

  async function transact(items: TransactItem[]) {
    await send(new TransactWriteCommand({ TransactItems: items }))
  }

  async function getItem(key: ItemKey): Promise<Record<string, unknown> | undefined> {
    const out = await send(new GetCommand({ TableName: tableName, Key: key, ConsistentRead: true }))
    return out.Item
  }

  // Drops a mark whose member no longer exists, unless that member came back meanwhile.
  async function dropStaleMark(addr: string, sub: string): Promise<boolean> {
    try {
      await transact([
        absentCheck(memberKey(sub)),
        {
          Update: {
            TableName: tableName,
            Key: addrKey(addr),
            UpdateExpression: 'REMOVE memberSub',
            ConditionExpression: 'memberSub = :sub',
            ExpressionAttributeValues: { ':sub': sub },
          },
        },
      ])
      return true
    } catch (error) {
      failedItems(error)
      return false
    }
  }

  // Why an address was refused. A blocked member's address is never called a member's.
  async function addressRefusal(
    input: SendInput,
    retried: boolean,
    retry: () => Promise<SendResult>,
  ): Promise<SendResult> {
    const refused: SendResult = { ok: false, reason: 'address_refused' }
    const sub = (await getAddr(input.addr))?.memberSub
    if (sub === undefined) return refused
    const member = await getItem(memberKey(sub))
    if (!member) {
      if (retried || !(await dropStaleMark(input.addr, sub))) return refused
      return retry()
    }
    const counts = member.status === 'active' || member.status === 'deleted'
    if (counts && !(await getItem(blockBySubKey(sub))))
      return { ok: false, reason: 'already_member' }
    return refused
  }

  async function sendMember(input: SendInput, retried = false): Promise<SendResult> {
    const { inviterSub, slots, now } = input
    let slot = await firstFreeSlot(inviterSub, slots, now)
    for (let attempt = 0; slot !== undefined; attempt++) {
      const invite = newInvite(input, slot)
      // Memory starts at expiry without waiting for cleanup. The claim's condition means every
      // date already on the address is past, so memoryUntil is the latest and sets the ttl.
      const memoryUntil = invite.expiresAt + settings.limits.inviteMemoryDays * DAY_MS
      try {
        await transact([
          {
            Update: {
              TableName: tableName,
              Key: slotKey(inviterSub, slot),
              UpdateExpression: 'SET inviteId = :id, expiresAt = :exp',
              ConditionExpression: 'attribute_not_exists(inviteId) OR expiresAt <= :now',
              ExpressionAttributeValues: {
                ':id': invite.inviteId,
                ':exp': invite.expiresAt,
                ':now': now,
              },
            },
          },
          addrClaim(
            input.addr,
            invite,
            Math.ceil(memoryUntil / 1000),
            '(attribute_not_exists(memoryUntil) OR memoryUntil <= :now) AND ' +
              '(attribute_not_exists(rejectedUntil) OR rejectedUntil <= :now) AND ' +
              '(attribute_not_exists(liveInvite) OR liveInviteUntil <= :now) AND ' +
              'attribute_not_exists(memberSub)',
            now,
            memoryUntil,
          ),
          invitePut(invite),
          blockCheck(input.emailNorm),
          {
            ConditionCheck: {
              TableName: tableName,
              Key: memberKey(inviterSub),
              ConditionExpression: '#s = :active AND attribute_not_exists(invitesOff)',
              ExpressionAttributeNames: { '#s': 'status' },
              ExpressionAttributeValues: { ':active': 'active' },
            },
          },
        ])
        return { ok: true, invite }
      } catch (error) {
        const failed = failedItems(error)
        if (failed.includes(3)) return { ok: false, reason: 'blocked' }
        if (failed.includes(0)) {
          if (attempt > 0) return { ok: false, reason: 'no_slot' }
          slot = await firstFreeSlot(inviterSub, slots, now)
          continue
        }
        if (failed.includes(1)) return addressRefusal(input, retried, () => sendMember(input, true))
        if (failed.includes(4)) return { ok: false, reason: 'inviter_not_allowed' }
        throw error
      }
    }
    return { ok: false, reason: 'no_slot' }
  }

  async function sendAdmin(input: SendInput, retried = false): Promise<SendResult> {
    const { now } = input
    const invite = newInvite(input, undefined)
    const addr = await getAddr(input.addr)
    const claimed = addr?.liveInvite !== undefined && (addr.liveInviteUntil ?? 0) > now
    const items: TransactItem[] = []
    const roles: ('addr' | 'invite' | 'block')[] = []
    if (!claimed) {
      const ttl = Math.ceil(
        Math.max(invite.expiresAt, addr?.memoryUntil ?? 0, addr?.rejectedUntil ?? 0) / 1000,
      )
      items.push(
        addrClaim(
          input.addr,
          invite,
          ttl,
          '(attribute_not_exists(liveInvite) OR liveInviteUntil <= :now) AND attribute_not_exists(memberSub)',
          now,
        ),
      )
      roles.push('addr')
    }
    items.push(invitePut(invite), blockCheck(input.emailNorm))
    roles.push('invite', 'block')
    if (claimed) {
      items.push({
        ConditionCheck: {
          TableName: tableName,
          Key: addrKey(input.addr),
          ConditionExpression: 'attribute_not_exists(memberSub)',
        },
      })
      roles.push('addr')
    }
    try {
      await transact(items)
      return { ok: true, invite }
    } catch (error) {
      const failed = failedItems(error).map((index) => roles[index])
      if (failed.includes('block')) return { ok: false, reason: 'blocked' }
      if (failed.includes('addr'))
        return addressRefusal(input, retried, () => sendAdmin(input, true))
      throw error
    }
  }

  async function get(inviteId: string): Promise<InviteItem | undefined> {
    const out = await send(
      new GetCommand({ TableName: tableName, Key: inviteKey(inviteId), ConsistentRead: true }),
    )
    return out.Item ? toInvite(out.Item) : undefined
  }

  function releaseCommand(
    addr: string,
    inviteId: string,
    item: AddrItem,
    memoryFrom?: number,
  ): UpdateCommand {
    if (memoryFrom === undefined) {
      return new UpdateCommand({
        TableName: tableName,
        Key: addrKey(addr),
        UpdateExpression: 'REMOVE liveInvite, liveInviteUntil',
        ConditionExpression: 'liveInvite = :id AND attribute_not_exists(memberSub)',
        ExpressionAttributeValues: { ':id': inviteId },
      })
    }
    const mem = Math.max(
      memoryFrom + settings.limits.inviteMemoryDays * DAY_MS,
      item.memoryUntil ?? 0,
    )
    const rejected = item.rejectedUntil
    return new UpdateCommand({
      TableName: tableName,
      Key: addrKey(addr),
      UpdateExpression: 'SET memoryUntil = :mem, #ttl = :ttl REMOVE liveInvite, liveInviteUntil',
      ConditionExpression:
        'liveInvite = :id AND attribute_not_exists(memberSub) AND ' +
        (rejected === undefined ? 'attribute_not_exists(rejectedUntil)' : 'rejectedUntil = :rej'),
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: {
        ':id': inviteId,
        ':mem': mem,
        ':ttl': Math.ceil(Math.max(mem, rejected ?? 0) / 1000),
        ...(rejected === undefined ? {} : { ':rej': rejected }),
      },
    })
  }

  async function releaseAddress(addr: string, inviteId: string, memoryFrom?: number) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const item = await getAddr(addr)
      if (item?.liveInvite !== inviteId) return
      try {
        await send(releaseCommand(addr, inviteId, item, memoryFrom))
        return
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) throw error
      }
    }
  }

  async function clearAddress(invite: InviteItem) {
    const item = await getAddr(invite.addr)
    if (item?.liveInvite !== invite.inviteId) return
    try {
      await send(
        new UpdateCommand({
          TableName: tableName,
          Key: addrKey(invite.addr),
          UpdateExpression: 'REMOVE liveInvite, liveInviteUntil, memoryUntil',
          ConditionExpression: 'liveInvite = :id',
          ExpressionAttributeValues: { ':id': invite.inviteId },
        }),
      )
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return
      throw error
    }
  }

  async function accept(
    invite: InviteItem,
    member: AcceptMember,
    now: number,
    inviterCheck: boolean,
  ): Promise<AcceptResult> {
    type Role = 'invite' | 'slot' | 'member' | 'block' | 'request' | 'inviter' | 'addr'
    const items: TransactItem[] = [
      {
        Update: {
          TableName: tableName,
          Key: inviteKey(invite.inviteId),
          UpdateExpression: 'SET #st = :accepted, acceptedBy = :sub REMOVE email, sentTo, #search',
          ConditionExpression: '#st = :open AND expiresAt > :now AND email = :email',
          ExpressionAttributeNames: { '#st': 'state', '#search': 'search' },
          ExpressionAttributeValues: {
            ':accepted': 'accepted',
            ':sub': member.googleSub,
            ':open': 'open',
            ':now': now,
            ':email': invite.email,
          },
        },
      },
    ]
    const roles: Role[] = ['invite']
    if (invite.slot !== undefined) {
      items.push(slotRelease(invite))
      roles.push('slot')
    }
    items.push(
      memberPut(tableName, {
        ...member,
        status: 'active',
        joinedAt: new Date(now).toISOString(),
        via: 'invite',
        invitedBy: invite.inviterSub,
        addr: invite.addr,
      }),
      absentCheck(blockBySubKey(member.googleSub)),
      absentCheck(blockByEmailKey(member.emailNorm)),
      { Delete: { TableName: tableName, Key: requestKey(member.googleSub) } },
    )
    roles.push('member', 'block', 'block', 'request')
    if (inviterCheck) {
      items.push({
        ConditionCheck: {
          TableName: tableName,
          Key: memberKey(invite.inviterSub),
          ConditionExpression: '#s = :active',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: { ':active': 'active' },
        },
      })
      roles.push('inviter')
    }
    // A member invite still honours a rejection; the admin's invite overrides it.
    const rejection = {
      expression: 'attribute_not_exists(rejectedUntil) OR rejectedUntil <= :now',
      values: { ':now': now },
    }
    items.push(
      memberMark(tableName, invite.addr, member.googleSub, inviterCheck ? rejection : undefined),
    )
    roles.push('addr')
    try {
      await transact(items)
    } catch (error) {
      const role = roles[cancelledAt(error)]
      if (role === 'member') return { ok: false, reason: 'already_member' }
      if (role === undefined || role === 'request') throw error
      return { ok: false, reason: 'invite_invalid' }
    }
    return { ok: true }
  }

  function endOpen(inviteId: string, to: 'cancelled' | 'expired', condition: string, now: number) {
    return {
      Update: {
        TableName: tableName,
        Key: inviteKey(inviteId),
        UpdateExpression: 'SET #st = :to REMOVE email, sentTo, #search',
        ConditionExpression: condition,
        ExpressionAttributeNames: { '#st': 'state', '#search': 'search' },
        ExpressionAttributeValues: {
          ':to': to,
          ':open': 'open',
          ...(condition.includes(':now') ? { ':now': now } : {}),
        },
      },
    } satisfies TransactItem
  }

  return {
    send: (input) => (input.isAdmin ? sendAdmin(input) : sendMember(input)),

    async close(inviteId, now) {
      const invite = await get(inviteId)
      if (!invite) return { ok: false, reason: 'not_found' }
      const items: TransactItem[] = [endOpen(inviteId, 'cancelled', '#st = :open', now)]
      if (holdsSlot(invite, now)) items.push(slotRelease(invite))
      try {
        await transact(items)
      } catch (error) {
        if (cancelledAt(error) === 0) return { ok: false, reason: 'not_open' }
        throw error
      }
      await releaseAddress(invite.addr, inviteId, now)
      return { ok: true }
    },

    async expire(inviteId, now) {
      const invite = await get(inviteId)
      if (!invite) return { ok: false, reason: 'not_found' }
      try {
        await transact([endOpen(inviteId, 'expired', '#st = :open AND expiresAt <= :now', now)])
      } catch (error) {
        if (cancelledAt(error) === 0) return { ok: false, reason: 'not_open' }
        throw error
      }
      await releaseAddress(invite.addr, inviteId, invite.expiresAt)
      return { ok: true }
    },

    async withdraw(inviteId) {
      const invite = await get(inviteId)
      if (!invite) return
      const items: TransactItem[] = [
        {
          Delete: {
            TableName: tableName,
            Key: inviteKey(inviteId),
            ConditionExpression: '#st = :open',
            ExpressionAttributeNames: { '#st': 'state' },
            ExpressionAttributeValues: { ':open': 'open' },
          },
        },
      ]
      if (invite.slot !== undefined) items.push(slotRelease(invite))
      try {
        await transact(items)
      } catch (error) {
        if (cancelledAt(error) === 0) return
        throw error
      }
      // A member invite wrote its memory with the claim; a failed mail leaves none.
      if (invite.slot === undefined) await releaseAddress(invite.addr, inviteId)
      else await clearAddress(invite)
    },

    releaseAddress,
    accept,
    get,

    async listByInviter(sub, startKey, options) {
      if (options) {
        const { items, nextKey } = await queryBatch(
          send,
          {
            TableName: tableName,
            IndexName: INDEX_NAME,
            KeyConditionExpression: 'gsi1pk = :pk',
            ExpressionAttributeValues: { ':pk': inviteIndexKey(sub, '', '').gsi1pk },
            ScanIndexForward: false,
          },
          andFilters(stateFilter(options), searchFilter(options.q)),
          INVITE_KEY_NAMES,
          startKey && { ...startKey },
        )
        return {
          invites: items.map(toInvite),
          ...(nextKey ? { nextKey: nextKey as unknown as IndexPageKey } : {}),
        }
      }
      const out = await send(
        new QueryCommand({
          TableName: tableName,
          IndexName: INDEX_NAME,
          KeyConditionExpression: 'gsi1pk = :pk',
          ExpressionAttributeValues: { ':pk': inviteIndexKey(sub, '', '').gsi1pk },
          ScanIndexForward: false,
          Limit: PAGE_ITEMS,
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
      )
      const nextKey = out.LastEvaluatedKey as IndexPageKey | undefined
      return { invites: (out.Items ?? []).map(toInvite), ...(nextKey ? { nextKey } : {}) }
    },

    async counts(sub, slots, now) {
      const pending = (await readSlots(sub)).filter((item) => slotBusy(item, now)).length
      return { pending, available: Math.max(0, slots - pending) }
    },
  }
}
