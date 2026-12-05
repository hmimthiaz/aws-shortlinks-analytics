import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import {
  addrKey,
  blockByEmailKey,
  blockBySubKey,
  blocksIndexKey,
  INDEX_NAME,
  memberIndexKey,
  memberKey,
  type ItemKey,
  type MemberStatus,
} from '../../src/shared/table-keys.js'
import type { Profile } from '../../src/shared/profile.js'
import { nameSearchOf, searchText } from '../../src/shared/search.js'
import type { DocSend } from './dynamo.js'
import type { IndexPageKey } from './index-cursor.js'
import { PAGE_ITEMS } from './link-store.js'
import { andFilters, countQuery, queryBatch, searchFilter } from './list-query.js'

export const MEMBER_VIAS = ['invite', 'request', 'admin'] as const
export interface MemberListOptions {
  via?: (typeof MEMBER_VIAS)[number]
  q?: string
}

export interface MemberItem {
  googleSub: string
  email: string
  emailNorm: string
  status: MemberStatus
  joinedAt: string
  via: (typeof MEMBER_VIAS)[number]
  invitedBy?: string
  invitesOff?: 'admin' | 'bounce'
  extraInvites?: number
  deletedAt?: string
  deletedBy?: DeletedBy
  blockedAt?: string
  // The blocked email that blocked this member at sign-in, when it is not emailNorm.
  blockedEmailNorm?: string
  // Keyed hash of emailNorm; its address record names this member (memberSub).
  addr: string
  name?: string
  picture?: string
  // Seconds: the sign-in the name and picture came from.
  profileAt?: number
  // ISO time of the last block or delete; MCP grants created at or before it are dead.
  mcpFenceAt?: string
}
type PersonProfile = Profile & { email: string; status?: MemberStatus }
type DeletedBy = 'admin' | 'self'
export type BlockKind = 'sub' | 'email'
export interface BlockItem {
  kind: BlockKind
  googleSub?: string
  emailNorm?: string
  reason?: string
  createdAt: string
}
export type TransactItem = NonNullable<
  ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems']
>[number]

export interface MemberStore {
  get(googleSub: string): Promise<MemberItem | undefined>
  setStatus(
    googleSub: string,
    from: MemberStatus[],
    to: MemberStatus,
    now: string,
    deletedBy?: DeletedBy,
  ): Promise<MemberItem | undefined>
  // Holds only while the account is still the self-deletion the member saw, inside the window,
  // and no block exists for the sub or any of the given normalised emails.
  restoreSelfDeleted(
    googleSub: string,
    emailNorms: string[],
    seenDeletedAt: string,
    cutoff: string,
    now: string,
  ): Promise<boolean>
  setAdminFields(
    googleSub: string,
    patch: { invitesOff?: boolean; extraInvites?: number },
  ): Promise<MemberItem | undefined>
  listByStatus(
    status: MemberStatus,
    startKey?: IndexPageKey,
    options?: MemberListOptions,
  ): Promise<{ members: MemberItem[]; nextKey?: IndexPageKey }>
  countByStatus(status: MemberStatus): Promise<number>
  getBlock(kind: BlockKind, value: string): Promise<BlockItem | undefined>
  putBlock(block: BlockItem): Promise<boolean>
  deleteBlock(kind: BlockKind, value: string): Promise<boolean>
  listBlocks(
    options: { kind?: BlockKind; q?: string },
    startKey?: IndexPageKey,
  ): Promise<{ blocks: BlockItem[]; nextKey?: IndexPageKey }>
  // Keeps the profile from the latest sign-in; an older one or a missing member is ignored.
  updateProfile(googleSub: string, profile: Profile, authTime: number): Promise<void>
  profiles(subs: string[]): Promise<Map<string, PersonProfile>>
}

const MEMBER_KEY_NAMES = ['pk', 'sk', 'gsi1pk', 'gsi1sk']
// BatchGetItem reads at most 100 keys a call; unread keys are retried with a short backoff.
const PROFILE_BATCH = 100
const PROFILE_ATTEMPTS = 4
const PROFILE_RETRY_MS = 50
const MEMBER_STATUSES: readonly string[] = ['active', 'blocked', 'deleted']

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function personProfile(item: Record<string, unknown>): PersonProfile | undefined {
  if (typeof item.googleSub !== 'string' || typeof item.email !== 'string') return undefined
  return {
    email: item.email,
    ...(typeof item.name === 'string' ? { name: item.name } : {}),
    ...(typeof item.picture === 'string' ? { picture: item.picture } : {}),
    ...(MEMBER_STATUSES.includes(String(item.status))
      ? { status: item.status as MemberStatus }
      : {}),
  }
}
const KEY_ATTRIBUTES = ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'search', 'nameSearch']

function toMember(item: Record<string, unknown>): MemberItem {
  const member = { ...item }
  for (const name of KEY_ATTRIBUTES) delete member[name]
  return member as unknown as MemberItem
}

function toBlock(item: Record<string, unknown>): BlockItem {
  const block = { ...item }
  for (const name of KEY_ATTRIBUTES) delete block[name]
  const kind: BlockKind = String(item.pk).startsWith('BLOCK#SUB#') ? 'sub' : 'email'
  return { ...block, kind } as unknown as BlockItem
}

export function blockKey(kind: BlockKind, value: string): ItemKey {
  return kind === 'sub' ? blockBySubKey(value) : blockByEmailKey(value)
}

function blockKeyOf(block: BlockItem): ItemKey {
  const value = block.kind === 'sub' ? block.googleSub : block.emailNorm
  if (value === undefined) throw new Error(`a ${block.kind} block needs its key value`)
  return blockKey(block.kind, value)
}

function blockItem(block: BlockItem): Record<string, unknown> {
  const fields = stripUndefined(block)
  delete fields.kind
  const key = blockKeyOf(block)
  return { ...key, ...blockIndexFields(block), ...fields }
}

export function blockIndexFields(block: BlockItem): {
  search: string
  gsi1pk: string
  gsi1sk: string
} {
  const key = blockKeyOf(block)
  return {
    search: searchText(block.emailNorm, block.googleSub, block.reason),
    ...blocksIndexKey(block.createdAt, key.pk),
  }
}

export function memberSearchFields(m: Pick<MemberItem, 'email' | 'googleSub' | 'name'>): {
  search: string
  nameSearch?: string
} {
  const nameSearch = nameSearchOf(m.name)
  return {
    search: searchText(m.email, m.googleSub),
    ...(nameSearch === undefined ? {} : { nameSearch }),
  }
}

function stripUndefined(fields: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined))
}

// The update that keeps a person's name and picture from their latest sign-in (authTime, seconds).
export function profileUpdate(key: ItemKey, profile: Profile, authTime: number) {
  const sets = ['profileAt = :t']
  const removes: string[] = []
  const values: Record<string, unknown> = { ':t': authTime }
  const nameSearch = nameSearchOf(profile.name)
  if (profile.name === undefined) removes.push('#name')
  else {
    sets.push('#name = :name')
    values[':name'] = profile.name
  }
  if (profile.picture === undefined) removes.push('picture')
  else {
    sets.push('picture = :picture')
    values[':picture'] = profile.picture
  }
  if (nameSearch === undefined) removes.push('nameSearch')
  else {
    sets.push('nameSearch = :nameSearch')
    values[':nameSearch'] = nameSearch
  }
  return {
    Key: key,
    UpdateExpression: `SET ${sets.join(', ')}${removes.length > 0 ? ` REMOVE ${removes.join(', ')}` : ''}`,
    ConditionExpression:
      'attribute_exists(pk) AND (attribute_not_exists(profileAt) OR profileAt < :t)',
    ExpressionAttributeNames: { '#name': 'name' },
    ExpressionAttributeValues: values,
  }
}

function statusUpdateInput(
  googleSub: string,
  from: MemberStatus[],
  to: MemberStatus,
  now: string,
  deletedBy?: DeletedBy,
) {
  let expression = 'SET #s = :to, gsi1pk = :gpk'
  const values: Record<string, unknown> = {
    ':to': to,
    ':gpk': memberIndexKey(to, '', '').gsi1pk,
  }
  if (to === 'blocked') {
    expression += ', blockedAt = :now, mcpFenceAt = :now'
    values[':now'] = now
  } else if (to === 'deleted') {
    expression += ', deletedAt = :now, mcpFenceAt = :now'
    values[':now'] = now
    if (deletedBy !== undefined) {
      expression += ', deletedBy = :by'
      values[':by'] = deletedBy
    }
  } else {
    expression += ' REMOVE blockedAt, blockedEmailNorm, deletedAt, deletedBy'
  }
  from.forEach((status, i) => {
    values[`:f${i}`] = status
  })
  return {
    Key: memberKey(googleSub),
    UpdateExpression: expression,
    ConditionExpression: `#s IN (${from.map((_, i) => `:f${i}`).join(', ')})`,
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: values,
  }
}

export function memberPut(tableName: string, member: MemberItem): TransactItem {
  return {
    Put: {
      TableName: tableName,
      Item: {
        ...memberKey(member.googleSub),
        ...memberIndexKey(member.status, member.joinedAt, member.googleSub),
        ...stripUndefined(member),
        ...memberSearchFields(member),
      },
      ConditionExpression: 'attribute_not_exists(pk)',
    },
  }
}

// Marks an address record as a member's: it keeps no expiry, and no invite can claim it.
export function memberMark(
  tableName: string,
  digest: string,
  sub: string,
  extra?: { expression: string; values: Record<string, unknown> },
): TransactItem {
  const owner = 'attribute_not_exists(memberSub) OR memberSub = :sub'
  return {
    Update: {
      TableName: tableName,
      Key: addrKey(digest),
      UpdateExpression:
        'SET memberSub = :sub REMOVE #ttl, liveInvite, liveInviteUntil, memoryUntil',
      ConditionExpression: extra ? `(${owner}) AND (${extra.expression})` : owner,
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':sub': sub, ...extra?.values },
    },
  }
}

export function statusUpdate(
  tableName: string,
  googleSub: string,
  from: MemberStatus[],
  to: MemberStatus,
  now: string,
): TransactItem {
  return { Update: { TableName: tableName, ...statusUpdateInput(googleSub, from, to, now) } }
}

export function blockPut(tableName: string, block: BlockItem): TransactItem {
  return { Put: { TableName: tableName, Item: blockItem(block) } }
}

export function blockDelete(tableName: string, kind: BlockKind, value: string): TransactItem {
  return { Delete: { TableName: tableName, Key: blockKey(kind, value) } }
}

export function dynamoMemberStore(tableName: string, send: DocSend): MemberStore {
  async function conditional<T>(run: () => Promise<T>, onConflict: T): Promise<T> {
    try {
      return await run()
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return onConflict
      throw error
    }
  }

  return {
    async get(googleSub) {
      const out = await send(
        new GetCommand({ TableName: tableName, Key: memberKey(googleSub), ConsistentRead: true }),
      )
      return out.Item ? toMember(out.Item) : undefined
    },

    async setStatus(googleSub, from, to, now, deletedBy) {
      return await conditional(async () => {
        const out = await send(
          new UpdateCommand({
            TableName: tableName,
            ...statusUpdateInput(googleSub, from, to, now, deletedBy),
            ReturnValues: 'ALL_NEW',
          }),
        )
        return out.Attributes ? toMember(out.Attributes) : undefined
      }, undefined)
    },

    async restoreSelfDeleted(googleSub, emailNorms, seenDeletedAt, cutoff, now) {
      const input = statusUpdateInput(googleSub, ['deleted'], 'active', now)
      const absent = (Key: ItemKey): TransactItem => ({
        ConditionCheck: {
          TableName: tableName,
          Key,
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      })
      try {
        await send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Update: {
                  TableName: tableName,
                  ...input,
                  ConditionExpression: `${input.ConditionExpression} AND deletedAt = :seen AND deletedBy <> :admin AND deletedAt > :cutoff`,
                  ExpressionAttributeValues: {
                    ...input.ExpressionAttributeValues,
                    ':seen': seenDeletedAt,
                    ':admin': 'admin',
                    ':cutoff': cutoff,
                  },
                },
              },
              absent(blockBySubKey(googleSub)),
              ...[...new Set(emailNorms)].map((email) => absent(blockByEmailKey(email))),
            ],
          }),
        )
        return true
      } catch (error) {
        const refused =
          error instanceof TransactionCanceledException &&
          (error.CancellationReasons ?? []).some(
            (reason) => reason.Code === 'ConditionalCheckFailed',
          )
        if (refused) return false
        throw error
      }
    },

    async setAdminFields(googleSub, patch) {
      const sets: string[] = []
      const removes: string[] = []
      const values: Record<string, unknown> = {}
      if (patch.invitesOff === true) {
        sets.push('invitesOff = :off')
        values[':off'] = 'admin'
      } else if (patch.invitesOff === false) {
        removes.push('invitesOff')
      }
      if (patch.extraInvites !== undefined) {
        sets.push('extraInvites = :extra')
        values[':extra'] = patch.extraInvites
      }
      if (sets.length === 0 && removes.length === 0) {
        throw new Error('setAdminFields needs at least one field')
      }
      const expression = [
        sets.length > 0 ? `SET ${sets.join(', ')}` : '',
        removes.length > 0 ? `REMOVE ${removes.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' ')
      return await conditional(async () => {
        const out = await send(
          new UpdateCommand({
            TableName: tableName,
            Key: memberKey(googleSub),
            UpdateExpression: expression,
            ConditionExpression: 'attribute_exists(pk)',
            ...(Object.keys(values).length > 0 ? { ExpressionAttributeValues: values } : {}),
            ReturnValues: 'ALL_NEW',
          }),
        )
        return out.Attributes ? toMember(out.Attributes) : undefined
      }, undefined)
    },

    async listByStatus(status, startKey, options) {
      if (options) {
        const via = options.via
          ? {
              expression: '#via = :via',
              names: { '#via': 'via' },
              values: { ':via': options.via },
            }
          : undefined
        const { items, nextKey } = await queryBatch(
          send,
          {
            TableName: tableName,
            IndexName: INDEX_NAME,
            KeyConditionExpression: 'gsi1pk = :pk',
            ExpressionAttributeValues: { ':pk': memberIndexKey(status, '', '').gsi1pk },
            ScanIndexForward: false,
          },
          andFilters(via, searchFilter(options.q, true)),
          MEMBER_KEY_NAMES,
          startKey && { ...startKey },
        )
        return {
          members: items.map(toMember),
          ...(nextKey ? { nextKey: nextKey as unknown as IndexPageKey } : {}),
        }
      }
      const out = await send(
        new QueryCommand({
          TableName: tableName,
          IndexName: INDEX_NAME,
          KeyConditionExpression: 'gsi1pk = :pk',
          ExpressionAttributeValues: { ':pk': memberIndexKey(status, '', '').gsi1pk },
          ScanIndexForward: false,
          Limit: PAGE_ITEMS,
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
      )
      const nextKey = out.LastEvaluatedKey as IndexPageKey | undefined
      return { members: (out.Items ?? []).map(toMember), ...(nextKey ? { nextKey } : {}) }
    },

    async countByStatus(status) {
      return await countQuery(
        send,
        {
          TableName: tableName,
          IndexName: INDEX_NAME,
          KeyConditionExpression: 'gsi1pk = :pk',
          ExpressionAttributeValues: { ':pk': memberIndexKey(status, '', '').gsi1pk },
        },
        undefined,
      )
    },

    async getBlock(kind, value) {
      const out = await send(
        new GetCommand({
          TableName: tableName,
          Key: blockKey(kind, value),
          ConsistentRead: true,
        }),
      )
      return out.Item ? toBlock(out.Item) : undefined
    },

    async putBlock(block) {
      return await conditional(async () => {
        await send(
          new PutCommand({
            TableName: tableName,
            Item: blockItem(block),
            ConditionExpression: 'attribute_not_exists(pk)',
          }),
        )
        return true
      }, false)
    },

    async deleteBlock(kind, value) {
      return await conditional(async () => {
        await send(
          new DeleteCommand({
            TableName: tableName,
            Key: blockKey(kind, value),
            ConditionExpression: 'attribute_exists(pk)',
          }),
        )
        return true
      }, false)
    },

    async listBlocks(options, startKey) {
      const kind = options.kind
        ? {
            expression: 'begins_with(pk, :kindPrefix)',
            values: { ':kindPrefix': `BLOCK#${options.kind.toUpperCase()}#` },
          }
        : undefined
      const { items, nextKey } = await queryBatch(
        send,
        {
          TableName: tableName,
          IndexName: INDEX_NAME,
          KeyConditionExpression: 'gsi1pk = :pk',
          ExpressionAttributeValues: { ':pk': blocksIndexKey('', '').gsi1pk },
          ScanIndexForward: false,
        },
        andFilters(kind, searchFilter(options.q)),
        MEMBER_KEY_NAMES,
        startKey && { ...startKey },
      )
      return {
        blocks: items.map(toBlock),
        ...(nextKey ? { nextKey: nextKey as unknown as IndexPageKey } : {}),
      }
    },

    async updateProfile(googleSub, profile, authTime) {
      await conditional(async () => {
        await send(
          new UpdateCommand({
            TableName: tableName,
            ...profileUpdate(memberKey(googleSub), profile, authTime),
          }),
        )
      }, undefined)
    },

    async profiles(subs) {
      const found = new Map<string, PersonProfile>()
      const unique = [...new Set(subs)]
      for (let start = 0; start < unique.length; start += PROFILE_BATCH) {
        let keys: Record<string, unknown>[] = unique
          .slice(start, start + PROFILE_BATCH)
          .map((sub): Record<string, unknown> => ({ ...memberKey(sub) }))
        for (let attempt = 0; keys.length > 0; attempt += 1) {
          if (attempt === PROFILE_ATTEMPTS) throw new Error('member profiles left unread')
          if (attempt > 0) await pause(PROFILE_RETRY_MS * 2 ** (attempt - 1))
          const out = await send(
            new BatchGetCommand({
              RequestItems: {
                [tableName]: {
                  Keys: keys,
                  ProjectionExpression: 'googleSub, email, #name, picture, #status',
                  ExpressionAttributeNames: { '#name': 'name', '#status': 'status' },
                },
              },
            }),
          )
          for (const item of out.Responses?.[tableName] ?? []) {
            const profile = personProfile(item)
            if (profile) found.set(String(item.googleSub), profile)
          }
          keys = out.UnprocessedKeys?.[tableName]?.Keys ?? []
        }
      }
      return found
    },
  }
}
