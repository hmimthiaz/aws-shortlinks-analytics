import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import { z } from 'zod'
import { normaliseEmail } from '../../src/shared/email.js'
import { errorName } from '../../src/shared/error-name.js'
import type { Profile } from '../../src/shared/profile.js'
import { DAY_MS } from '../../src/shared/time.js'
import {
  blocksIndexKey,
  inviteIndexKey,
  linkIndexKey,
  memberIndexKey,
  memberKey,
} from '../../src/shared/table-keys.js'
import type { ApiDeps, ApiRequest, Routes } from './api.js'
import type { DocSend } from './dynamo.js'
import { dynamoGrantStore } from './grant-store.js'
import { errorResult, json, type Result } from './http.js'
import { decodeIndexCursor, encodeIndexCursor, type IndexPageKey } from './index-cursor.js'
import { inviteView, withAcceptedProfiles } from './invite-routes.js'
import type { InviteListOptions, InviteStore } from './invite-store.js'
import { LINK_FILTERS, type LinkStore, type LinkView } from './link-store.js'
import { qParam } from './list-query.js'
import { memberActivity } from './member-activity.js'
import {
  blockDelete,
  blockKey,
  blockPut,
  MEMBER_VIAS,
  statusUpdate,
  type BlockItem,
  type BlockKind,
  type MemberItem,
  type MemberListOptions,
  type MemberStore,
  type TransactItem,
} from './member-store.js'

export type AccountDeps = Pick<ApiDeps, 'settings' | 'admin' | 'now'> & {
  members: MemberStore
  invites: InviteStore
  links: LinkStore
  tableName: string
  send: DocSend
  timeZone: string
}

const SUB = /^\d{1,255}$/
const MEMBER_PATH = /^\/api\/admin\/members\/([^/]+)(?:\/(block|unblock|links|invites))?$/
const BLOCK_PATH = /^\/api\/admin\/blocks\/([^/]+)\/([^/]+)$/
// Invite slot keys have two digits.
const MAX_SLOTS = 99
const STATUSES = ['active', 'blocked', 'deleted'] as const
const INVITE_STATES = ['waiting', 'accepted', 'expired'] as const

const memberLinksQuery = z.object({
  status: z.enum(LINK_FILTERS).optional(),
  q: qParam.optional(),
  deleted: z.literal('1').optional(),
})
const memberInvitesQuery = z.object({
  state: z.enum(INVITE_STATES).optional(),
  q: qParam.optional(),
})

const blockBody = z
  .strictObject({
    email: z.email().max(254).optional(),
    googleSub: z.string().regex(SUB).optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .refine((value) => (value.email === undefined) !== (value.googleSub === undefined))
const memberBlockBody = z.strictObject({ reason: z.string().trim().max(500).optional() })

const notFound = (): Result => errorResult(404, 'not_found')
const invalidRequest = (): Result => errorResult(400, 'invalid_request')
const methodNotAllowed = (): Result => errorResult(405, 'method_not_allowed')
const cannotTargetSelf = (): Result =>
  errorResult(409, 'cannot_target_self', "You can't do that to your own account.")
const cannotRestore = (): Result => errorResult(409, 'cannot_restore')

function cancelledAtFirst(error: unknown): boolean {
  if (!(error instanceof TransactionCanceledException)) return false
  return error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed'
}

// False, and logged, when a connection could not be closed.
async function connectionsEnded(
  endConnections: (googleSub: string) => Promise<void>,
  sub: string,
): Promise<boolean> {
  try {
    await endConnections(sub)
    return true
  } catch (error) {
    console.error('Connections not closed', { error: errorName(error) })
    return false
  }
}

function normalised(email: string): string | undefined {
  try {
    return normaliseEmail(email)
  } catch {
    return undefined
  }
}

// A block record read at sign-in; the first one found is the one that triggers the block.
export interface FoundBlock {
  kind: BlockKind
  value: string
  reason?: string
}

export interface MemberBlocker {
  // Undefined when the member's status moved first.
  block: (member: MemberItem, reason: string | undefined) => Promise<MemberItem | undefined>
  // False when the triggering block was removed meanwhile, so the member is not blocked.
  blockAtSignIn: (member: MemberItem, found: [FoundBlock, ...FoundBlock[]]) => Promise<boolean>
  closeOpenInvites: (googleSub: string) => Promise<void>
  endConnections: (googleSub: string) => Promise<void>
}

export function memberBlocker(
  deps: Pick<AccountDeps, 'members' | 'invites' | 'tableName' | 'send' | 'now'>,
): MemberBlocker {
  const { members, invites, tableName } = deps
  const grants = dynamoGrantStore(tableName, deps.send)

  // Throws when a connection could not be closed.
  async function endConnections(sub: string): Promise<void> {
    await grants.revokeForMember(sub)
  }

  // System action: members cannot cancel invites, so blocking or deleting closes them.
  async function closeOpenInvites(sub: string): Promise<void> {
    const now = deps.now()
    let startKey: IndexPageKey | undefined
    do {
      const page = await invites.listByInviter(sub, startKey)
      for (const invite of page.invites) {
        if (invite.state === 'open') await invites.close(invite.inviteId, now)
      }
      startKey = page.nextKey
    } while (startKey)
  }

  // The block already stands; invites from a blocked inviter cannot be accepted and expire.
  async function closeInvitesAfterBlock(sub: string): Promise<void> {
    try {
      await closeOpenInvites(sub)
    } catch (error) {
      console.error('Closing invites after a block failed', { error: errorName(error) })
    }
  }

  // A deleted account keeps its status so the purge still runs; the block records refuse it.
  function stillDeleted(googleSub: string): TransactItem {
    return {
      ConditionCheck: {
        TableName: tableName,
        Key: memberKey(googleSub),
        ConditionExpression: '#s = :deleted',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':deleted': 'deleted' },
      },
    }
  }

  async function block(
    member: MemberItem,
    reason: string | undefined,
  ): Promise<MemberItem | undefined> {
    const now = new Date(deps.now()).toISOString()
    const { googleSub, emailNorm } = member
    const deleted = member.status === 'deleted'
    const fields = { googleSub, emailNorm, createdAt: now, ...(reason ? { reason } : {}) }
    try {
      await deps.send(
        new TransactWriteCommand({
          TransactItems: [
            deleted
              ? stillDeleted(googleSub)
              : statusUpdate(tableName, googleSub, ['active'], 'blocked', now),
            blockPut(tableName, { kind: 'sub', ...fields }),
            blockPut(tableName, { kind: 'email', ...fields }),
          ],
        }),
      )
    } catch (error) {
      if (cancelledAtFirst(error)) return undefined
      throw error
    }
    await closeInvitesAfterBlock(googleSub)
    // The fence the block wrote already ends old grants; unblock and the purge retry this.
    await connectionsEnded(endConnections, googleSub)
    return deleted ? member : { ...member, status: 'blocked', blockedAt: now }
  }

  function blockedStatus(googleSub: string, now: string, otherEmail?: string): TransactItem {
    const item = statusUpdate(tableName, googleSub, ['active'], 'blocked', now)
    if (otherEmail === undefined || !item.Update) return item
    return {
      Update: {
        ...item.Update,
        UpdateExpression: `${item.Update.UpdateExpression}, blockedEmailNorm = :blockedEmail`,
        ExpressionAttributeValues: {
          ...item.Update.ExpressionAttributeValues,
          ':blockedEmail': otherEmail,
        },
      },
    }
  }

  // Index 0 is the status, index 1 the triggering block; existing block records stay as written.
  async function blockAtSignIn(
    member: MemberItem,
    found: [FoundBlock, ...FoundBlock[]],
  ): Promise<boolean> {
    const [trigger] = found
    const now = new Date(deps.now()).toISOString()
    const { googleSub, emailNorm } = member
    const fields = {
      googleSub,
      emailNorm,
      createdAt: now,
      ...(trigger.reason ? { reason: trigger.reason } : {}),
    }
    const exists = (kind: BlockKind, value: string): boolean =>
      found.some((b) => b.kind === kind && b.value === value)
    const otherEmail = found.find((b) => b.kind === 'email' && b.value !== emailNorm)?.value
    const items: TransactItem[] = [
      blockedStatus(googleSub, now, otherEmail),
      {
        ConditionCheck: {
          TableName: tableName,
          Key: blockKey(trigger.kind, trigger.value),
          ConditionExpression: 'attribute_exists(pk)',
        },
      },
    ]
    const records: BlockItem[] = [
      { kind: 'sub', ...fields },
      { kind: 'email', ...fields },
    ]
    for (const record of records) {
      const value = record.kind === 'sub' ? googleSub : emailNorm
      if (exists(record.kind, value)) continue
      const put = blockPut(tableName, record).Put
      if (put) items.push({ Put: { ...put, ConditionExpression: 'attribute_not_exists(pk)' } })
    }
    try {
      await deps.send(new TransactWriteCommand({ TransactItems: items }))
    } catch (error) {
      if (!(error instanceof TransactionCanceledException)) throw error
      const codes = error.CancellationReasons?.map((reason) => reason.Code) ?? []
      if (codes[0] === 'ConditionalCheckFailed') return true
      if (codes[1] === 'ConditionalCheckFailed') return false
      // Parallel first requests: the other one may have blocked the member already.
      if ((await members.get(googleSub))?.status === 'blocked') return true
      throw error
    }
    await closeInvitesAfterBlock(googleSub)
    // The fence the block wrote already ends old grants; unblock and the purge retry this.
    await connectionsEnded(endConnections, googleSub)
    return true
  }

  return { block, blockAtSignIn, closeOpenInvites, endConnections }
}

export function createAccountRoutes(deps: AccountDeps): Routes {
  const { members, invites, settings, tableName } = deps
  const nowIso = (): string => new Date(deps.now()).toISOString()
  const adminEmailNorm = normaliseEmail(deps.admin.email)

  const patchBody = z
    .strictObject({
      invitesOff: z.boolean().optional(),
      extraInvites: z
        .number()
        .int()
        .min(0)
        .max(MAX_SLOTS - settings.limits.openInvitesPerMember)
        .optional(),
    })
    .refine((value) => Object.keys(value).length > 0)

  const isSelf = (sub: string): boolean => sub === deps.admin.googleSub

  async function transact(items: TransactItem[]): Promise<void> {
    await deps.send(new TransactWriteCommand({ TransactItems: items }))
  }

  const { block, closeOpenInvites, endConnections } = memberBlocker(deps)

  // Old grants must be gone before a member becomes active again.
  async function cleanupOrBusy(sub: string): Promise<Result | undefined> {
    if (await connectionsEnded(endConnections, sub)) return undefined
    return errorResult(503, 'busy', "Could not disconnect this member's apps. Try again.")
  }

  async function blockMember(member: MemberItem, reason: string | undefined): Promise<Result> {
    const blocked = await block(member, reason)
    if (blocked) return json(200, { member: blocked })
    return member.status === 'deleted'
      ? errorResult(409, 'conflict')
      : errorResult(409, 'already_blocked')
  }

  async function unblockMember(member: MemberItem): Promise<MemberItem | undefined> {
    const other = member.blockedEmailNorm
    if (member.status === 'deleted') {
      const sub = await members.deleteBlock('sub', member.googleSub)
      const email = await members.deleteBlock('email', member.emailNorm)
      const otherEmail = other !== undefined && (await members.deleteBlock('email', other))
      return sub || email || otherEmail ? member : undefined
    }
    try {
      await transact([
        statusUpdate(tableName, member.googleSub, ['blocked'], 'active', nowIso()),
        blockDelete(tableName, 'sub', member.googleSub),
        blockDelete(tableName, 'email', member.emailNorm),
        ...(other === undefined ? [] : [blockDelete(tableName, 'email', other)]),
      ])
    } catch (error) {
      if (cancelledAtFirst(error)) return undefined
      throw error
    }
    const active: MemberItem = { ...member, status: 'active' }
    delete active.blockedAt
    delete active.blockedEmailNorm
    delete active.deletedAt
    return active
  }

  async function deleteOwn(req: ApiRequest): Promise<Result> {
    const { actor } = req
    if (actor.isAdmin) return cannotTargetSelf()
    const now = deps.now()
    const member = await members.setStatus(
      actor.googleSub,
      ['active'],
      'deleted',
      new Date(now).toISOString(),
      'self',
    )
    if (!member) return errorResult(409, 'conflict')
    await closeOpenInvites(actor.googleSub)
    await connectionsEnded(endConnections, actor.googleSub)
    const restoreUntil = now + settings.limits.deletedAccountRecoveryDays * DAY_MS
    return json(200, { state: 'deleted', restoreUntil: new Date(restoreUntil).toISOString() })
  }

  async function restoreOwn(req: ApiRequest): Promise<Result> {
    const { actor } = req
    const { member } = actor
    if (actor.state !== 'deleted' || member?.deletedBy === 'admin') return cannotRestore()
    const now = deps.now()
    if (actor.restoreUntil !== undefined && actor.restoreUntil <= now) {
      return errorResult(409, 'restore_expired', 'This account can no longer be restored.')
    }
    if (member?.deletedAt === undefined) return cannotRestore()
    const { deletedAt } = member
    const busy = await cleanupOrBusy(actor.googleSub)
    if (busy) return busy
    const cutoff = now - settings.limits.deletedAccountRecoveryDays * DAY_MS
    const restored = await members.restoreSelfDeleted(
      actor.googleSub,
      [member.emailNorm, actor.emailNorm],
      deletedAt,
      new Date(cutoff).toISOString(),
      new Date(now).toISOString(),
    )
    return restored ? json(200, { state: 'member' }) : cannotRestore()
  }

  async function listMembers(query: ApiRequest['query']): Promise<Result> {
    const status = query.status ?? 'active'
    if (!(STATUSES as readonly string[]).includes(status)) return invalidRequest()
    const typed = status as (typeof STATUSES)[number]
    let startKey: IndexPageKey | undefined
    if (query.cursor) {
      startKey = decodeIndexCursor(query.cursor)
      if (!startKey || startKey.gsi1pk !== memberIndexKey(typed, '', '').gsi1pk) {
        return invalidRequest()
      }
    }
    const options: MemberListOptions = {}
    if (query.via !== undefined) {
      if (!(MEMBER_VIAS as readonly string[]).includes(query.via)) return invalidRequest()
      options.via = query.via as (typeof MEMBER_VIAS)[number]
    }
    if (query.q !== undefined) {
      const q = qParam.safeParse(query.q)
      if (!q.success) return invalidRequest()
      options.q = q.data
    }
    const [page, counts] = await Promise.all([
      members.listByStatus(typed, startKey, options),
      startKey ? undefined : memberCounts(),
    ])
    const inviters = await inviterProfiles(page.members)
    return json(200, {
      items: page.members.map((member) => {
        const inviter = member.invitedBy ? inviters.get(member.invitedBy) : undefined
        return inviter
          ? { ...member, inviter: { email: inviter.email, name: inviter.name } }
          : member
      }),
      nextCursor: page.nextKey ? encodeIndexCursor(page.nextKey) : null,
      ...(counts ? { counts } : {}),
    })
  }

  async function memberCounts(): Promise<Record<(typeof STATUSES)[number], number>> {
    const [active, blocked, deleted] = await Promise.all(
      STATUSES.map((status) => members.countByStatus(status)),
    )
    return { active: active ?? 0, blocked: blocked ?? 0, deleted: deleted ?? 0 }
  }

  async function inviterProfiles(items: { invitedBy?: string }[]) {
    const subs = [...new Set(items.flatMap((item) => (item.invitedBy ? [item.invitedBy] : [])))]
    return subs.length > 0 ? await members.profiles(subs) : new Map<string, never>()
  }

  async function showMember(member: MemberItem): Promise<Result> {
    const inviterSub = member.invitedBy
    const [inviter, activity] = await Promise.all([
      inviterSub === undefined
        ? undefined
        : members.profiles([inviterSub]).then((found) => found.get(inviterSub)),
      memberActivity(deps, member.googleSub),
    ])
    return json(200, {
      member,
      ...(inviter && inviterSub ? { inviter: { googleSub: inviterSub, ...inviter } } : {}),
      activity,
    })
  }

  // An undefined key is a missing cursor; null is one that is bad or not this list's.
  function ownCursor(cursor: string | undefined, gsi1pk: string): IndexPageKey | undefined | null {
    if (cursor === undefined) return undefined
    const key = decodeIndexCursor(cursor)
    return key?.gsi1pk === gsi1pk ? key : null
  }

  function restorable(link: LinkView): LinkView {
    if (link.deletedAt === undefined) return link
    const until = Date.parse(link.deletedAt) + settings.limits.deletedLinkRecoveryDays * DAY_MS
    return { ...link, restoreUntil: new Date(until).toISOString() }
  }

  async function memberLinks(sub: string, query: ApiRequest['query']): Promise<Result> {
    const parsed = memberLinksQuery.safeParse(query)
    const startKey = ownCursor(query.cursor, linkIndexKey(sub, '', '').gsi1pk)
    if (!parsed.success || startKey === null) return invalidRequest()
    const { status, q, deleted } = parsed.data
    const page = await deps.links.ownerLinks(sub, { status, q, deleted: deleted === '1' }, startKey)
    return json(200, {
      items: page.links.map(restorable),
      nextCursor: page.nextKey ? encodeIndexCursor(page.nextKey) : null,
    })
  }

  async function memberInvites(sub: string, query: ApiRequest['query']): Promise<Result> {
    const parsed = memberInvitesQuery.safeParse(query)
    const startKey = ownCursor(query.cursor, inviteIndexKey(sub, '', '').gsi1pk)
    if (!parsed.success || startKey === null) return invalidRequest()
    const now = deps.now()
    const options: InviteListOptions = { ...parsed.data, now }
    const page = await invites.listByInviter(sub, startKey, options)
    const items = page.invites.map((invite) => inviteView(invite, now))
    return json(200, {
      items: await withAcceptedProfiles(items, members, 'admin'),
      nextCursor: page.nextKey ? encodeIndexCursor(page.nextKey) : null,
    })
  }

  async function memberReader(
    sub: string,
    req: ApiRequest,
    action: 'links' | 'invites' | undefined,
  ): Promise<Result> {
    if (req.method !== 'GET') return methodNotAllowed()
    const member = await members.get(sub)
    if (!member) return notFound()
    if (action === 'links') return memberLinks(sub, req.query)
    if (action === 'invites') return memberInvites(sub, req.query)
    return showMember(member)
  }

  async function patchMember(sub: string, body: unknown): Promise<Result> {
    const parsed = patchBody.safeParse(body)
    if (!parsed.success) return invalidRequest()
    const member = await members.setAdminFields(sub, parsed.data)
    return member ? json(200, { member }) : notFound()
  }

  async function blockById(sub: string, body: unknown): Promise<Result> {
    const parsed = memberBlockBody.safeParse(body ?? {})
    if (!parsed.success) return invalidRequest()
    const member = await members.get(sub)
    if (!member) return notFound()
    return blockMember(member, parsed.data.reason)
  }

  async function unblockById(sub: string): Promise<Result> {
    const member = await members.get(sub)
    if (!member) return notFound()
    // An active member's grants are live, not old.
    if (member.status === 'active') return errorResult(409, 'not_blocked')
    const busy = await cleanupOrBusy(sub)
    if (busy) return busy
    const unblocked = await unblockMember(member)
    return unblocked ? json(200, { member: unblocked }) : errorResult(409, 'not_blocked')
  }

  async function deleteMember(sub: string): Promise<Result> {
    const member = await members.setStatus(sub, ['active', 'blocked'], 'deleted', nowIso(), 'admin')
    if (!member) return errorResult(409, 'already_deleted')
    await closeOpenInvites(sub)
    await connectionsEnded(endConnections, sub)
    return json(200, { member })
  }

  async function memberRoute(req: ApiRequest, sub: string, action?: string): Promise<Result> {
    if (!SUB.test(sub)) return notFound()
    if (isSelf(sub)) return cannotTargetSelf()
    if (action === 'block')
      return req.method === 'POST' ? blockById(sub, req.body) : methodNotAllowed()
    if (action === 'unblock') return req.method === 'POST' ? unblockById(sub) : methodNotAllowed()
    if (action === 'links' || action === 'invites') return memberReader(sub, req, action)
    switch (req.method) {
      case 'GET':
        return memberReader(sub, req, undefined)
      case 'PATCH':
        return patchMember(sub, req.body)
      case 'DELETE':
        return deleteMember(sub)
      default:
        return methodNotAllowed()
    }
  }

  async function listBlocks(query: ApiRequest['query']): Promise<Result> {
    let startKey: IndexPageKey | undefined
    if (query.cursor) {
      startKey = decodeIndexCursor(query.cursor)
      if (!startKey || startKey.gsi1pk !== blocksIndexKey('', '').gsi1pk) return invalidRequest()
    }
    const options: { kind?: BlockKind; q?: string } = {}
    if (query.kind !== undefined) {
      const kind = z.enum(['sub', 'email']).safeParse(query.kind)
      if (!kind.success) return invalidRequest()
      options.kind = kind.data
    }
    if (query.q !== undefined) {
      const q = qParam.safeParse(query.q)
      if (!q.success) return invalidRequest()
      options.q = q.data
    }
    const page = await members.listBlocks(options, startKey)
    const subs = page.blocks.flatMap((b) => (b.kind === 'sub' && b.googleSub ? [b.googleSub] : []))
    const people = subs.length > 0 ? await members.profiles(subs) : new Map<string, Profile>()
    return json(200, {
      items: page.blocks.map((block) => {
        const person = block.googleSub === undefined ? undefined : people.get(block.googleSub)
        return {
          ...block,
          ...(person?.name === undefined ? {} : { name: person.name }),
          ...(person?.picture === undefined ? {} : { picture: person.picture }),
        }
      }),
      nextCursor: page.nextKey ? encodeIndexCursor(page.nextKey) : null,
    })
  }

  // Friends-only scale: every page of active then deleted members is read.
  async function memberByEmail(emailNorm: string): Promise<MemberItem | undefined> {
    for (const status of ['active', 'deleted'] as const) {
      let startKey: IndexPageKey | undefined
      do {
        const page = await members.listByStatus(status, startKey)
        const found = page.members.find((member) => member.emailNorm === emailNorm)
        if (found) return found
        startKey = page.nextKey
      } while (startKey)
    }
    return undefined
  }

  async function addBlock(body: unknown): Promise<Result> {
    const parsed = blockBody.safeParse(body)
    if (!parsed.success) return invalidRequest()
    const { email, googleSub, reason } = parsed.data
    let block: BlockItem
    if (googleSub !== undefined) {
      if (isSelf(googleSub)) return cannotTargetSelf()
      const member = await members.get(googleSub)
      if (member) return blockMember(member, reason)
      block = { kind: 'sub', googleSub, createdAt: nowIso() }
    } else {
      const emailNorm = normalised(email ?? '')
      if (emailNorm === undefined) return invalidRequest()
      if (emailNorm === adminEmailNorm) return cannotTargetSelf()
      const member = await memberByEmail(emailNorm)
      if (member) return blockMember(member, reason)
      block = { kind: 'email', emailNorm, createdAt: nowIso() }
    }
    if (reason) block.reason = reason
    const stored = await members.putBlock(block)
    return stored ? json(201, { block }) : errorResult(409, 'already_blocked')
  }

  async function removeBlock(kindSegment: string, valueSegment: string): Promise<Result> {
    if (kindSegment !== 'sub' && kindSegment !== 'email') return notFound()
    const kind: BlockKind = kindSegment
    let value: string
    try {
      value = decodeURIComponent(valueSegment)
    } catch {
      return notFound()
    }
    if (kind === 'sub' ? !SUB.test(value) : value.length > 254) return notFound()
    if (kind === 'sub' ? isSelf(value) : value === adminEmailNorm) return cannotTargetSelf()
    if (kind === 'sub') {
      const member = await members.get(value)
      if (member?.status === 'blocked' || member?.status === 'deleted') {
        const busy = await cleanupOrBusy(value)
        if (busy) return busy
        const unblocked = await unblockMember(member)
        return unblocked ? json(200, { ok: true }) : errorResult(409, 'not_blocked')
      }
    }
    return (await members.deleteBlock(kind, value)) ? json(200, { ok: true }) : notFound()
  }

  return async (req) => {
    if (req.path === '/api/account') {
      return req.method === 'DELETE' ? deleteOwn(req) : methodNotAllowed()
    }
    if (req.path === '/api/account/restore') {
      return req.method === 'POST' ? restoreOwn(req) : methodNotAllowed()
    }
    if (req.path === '/api/admin/members') {
      return req.method === 'GET' ? listMembers(req.query) : methodNotAllowed()
    }
    if (req.path === '/api/admin/blocks') {
      if (req.method === 'GET') return listBlocks(req.query)
      return req.method === 'POST' ? addBlock(req.body) : methodNotAllowed()
    }
    if (req.path.startsWith('/api/admin/members/')) {
      const match = MEMBER_PATH.exec(req.path)
      return match ? memberRoute(req, match[1] ?? '', match[2]) : notFound()
    }
    if (req.path.startsWith('/api/admin/blocks/')) {
      const match = BLOCK_PATH.exec(req.path)
      if (!match) return notFound()
      return req.method === 'DELETE'
        ? removeBlock(match[1] ?? '', match[2] ?? '')
        : methodNotAllowed()
    }
    return undefined
  }
}
