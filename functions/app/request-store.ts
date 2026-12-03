import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, PutCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import type { Profile } from '../../src/shared/profile.js'
import { nameSearchOf, searchText } from '../../src/shared/search.js'
import {
  addrKey,
  blockByEmailKey,
  blockBySubKey,
  INDEX_NAME,
  requestIndexKey,
  requestKey,
  type RequestState,
} from '../../src/shared/table-keys.js'
import type { DocSend } from './dynamo.js'
import type { IndexPageKey } from './index-cursor.js'
import {
  memberMark,
  memberPut,
  profileUpdate,
  type MemberItem,
  type TransactItem,
} from './member-store.js'
import {
  andFilters,
  countQuery,
  queryBatch,
  searchFilter,
  type BaseQuery,
  type Filter,
} from './list-query.js'

export interface RequestItem {
  googleSub: string
  email: string
  emailNorm: string
  reason: string
  state: RequestState
  createdAt: string
  decidedAt?: string
  // Epoch milliseconds.
  expiresAt: number
  ttl: number
  name?: string
  picture?: string
  // Seconds: the sign-in the name and picture came from.
  profileAt?: number
}

export interface AddrItem {
  // The member this address belongs to; set while they are a member, so it never expires.
  memberSub?: string
  memoryUntil?: number
  liveInvite?: string
  liveInviteUntil?: number
  rejectedUntil?: number
  ttl?: number
}

export interface RequestStore {
  get(googleSub: string): Promise<RequestItem | undefined>
  put(item: RequestItem, now: number): Promise<boolean>
  listByState(
    state: RequestState,
    startKey: IndexPageKey | undefined,
    options: { q?: string; now: number },
  ): Promise<{ requests: RequestItem[]; nextKey?: IndexPageKey }>
  // Pending counts and lists leave out expired requests; now is epoch milliseconds.
  countByState(state: RequestState, now: number): Promise<number>
  getAddr(digest: string): Promise<AddrItem | undefined>
  // createdAt is the one the admin saw; a request replaced since then fails at index 0.
  // Index 4 marks the address as this member's; it fails if another member holds it.
  approveItems(request: RequestItem, createdAt: string, digest: string, now: number): TransactItem[]
  // The address update holds only while memoryUntil and liveInviteUntil still match addr.
  rejectItems(
    request: RequestItem,
    createdAt: string,
    digest: string,
    addr: AddrItem | undefined,
    until: number,
    now: number,
  ): TransactItem[]
  transact(items: TransactItem[]): Promise<void>
  // Keeps the profile from the latest sign-in; an older one or a missing request is ignored.
  updateProfile(googleSub: string, profile: Profile, authTime: number): Promise<void>
}

const KEY_ATTRIBUTES = ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'search', 'nameSearch']

export function requestSearchFields(
  r: Pick<RequestItem, 'email' | 'googleSub' | 'reason' | 'name'>,
): { search: string; nameSearch?: string } {
  const nameSearch = nameSearchOf(r.name)
  return {
    search: searchText(r.email, r.googleSub, r.reason),
    ...(nameSearch === undefined ? {} : { nameSearch }),
  }
}

function toRequest(item: Record<string, unknown>): RequestItem {
  const request = { ...item }
  for (const name of KEY_ATTRIBUTES) delete request[name]
  return request as unknown as RequestItem
}

function unchanged(
  name: 'memoryUntil' | 'liveInviteUntil',
  value: number | undefined,
): { condition: string; values: Record<string, number> } {
  if (value === undefined) return { condition: `attribute_not_exists(${name})`, values: {} }
  return { condition: `${name} = :${name}`, values: { [`:${name}`]: value } }
}

function toAddr(item: Record<string, unknown>): AddrItem {
  const addr = { ...item }
  for (const name of KEY_ATTRIBUTES) delete addr[name]
  return addr
}

const INDEX_KEY_NAMES = ['pk', 'sk', 'gsi1pk', 'gsi1sk']

// A pending request past expiresAt is gone; a rejected one's expiresAt ends its cooldown instead.
function liveFilter(state: RequestState, now: number): Filter | undefined {
  if (state !== 'pending') return undefined
  return { expression: 'expiresAt > :now', values: { ':now': now } }
}

export function dynamoRequestStore(tableName: string, send: DocSend): RequestStore {
  function stateQuery(state: RequestState): BaseQuery {
    return {
      TableName: tableName,
      IndexName: INDEX_NAME,
      KeyConditionExpression: 'gsi1pk = :pk',
      ExpressionAttributeValues: { ':pk': requestIndexKey(state, '', '').gsi1pk },
      ScanIndexForward: false,
    }
  }

  return {
    async get(googleSub) {
      const out = await send(
        new GetCommand({ TableName: tableName, Key: requestKey(googleSub), ConsistentRead: true }),
      )
      return out.Item ? toRequest(out.Item) : undefined
    },

    async put(item, now) {
      try {
        await send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...requestKey(item.googleSub),
              ...requestIndexKey(item.state, item.createdAt, item.googleSub),
              ...item,
              ...requestSearchFields(item),
            },
            ConditionExpression: 'attribute_not_exists(pk) OR expiresAt <= :now',
            ExpressionAttributeValues: { ':now': now },
          }),
        )
        return true
      } catch (error) {
        if (error instanceof ConditionalCheckFailedException) return false
        throw error
      }
    },

    async listByState(state, startKey, options) {
      const { items, nextKey } = await queryBatch(
        send,
        stateQuery(state),
        andFilters(liveFilter(state, options.now), searchFilter(options.q, true)),
        INDEX_KEY_NAMES,
        startKey && { ...startKey },
      )
      return {
        requests: items.map(toRequest),
        ...(nextKey ? { nextKey: nextKey as unknown as IndexPageKey } : {}),
      }
    },

    countByState(state, now) {
      return countQuery(send, stateQuery(state), liveFilter(state, now))
    },

    async getAddr(digest) {
      const out = await send(
        new GetCommand({ TableName: tableName, Key: addrKey(digest), ConsistentRead: true }),
      )
      return out.Item ? toAddr(out.Item) : undefined
    },

    approveItems(request, createdAt, digest, now) {
      const member: MemberItem = {
        googleSub: request.googleSub,
        email: request.email,
        emailNorm: request.emailNorm,
        status: 'active',
        joinedAt: new Date(now).toISOString(),
        via: 'request',
        addr: digest,
        ...(request.name === undefined ? {} : { name: request.name }),
        ...(request.picture === undefined ? {} : { picture: request.picture }),
        ...(request.profileAt === undefined ? {} : { profileAt: request.profileAt }),
      }
      return [
        {
          Delete: {
            TableName: tableName,
            Key: requestKey(request.googleSub),
            ConditionExpression: '#st = :pending AND expiresAt > :now AND createdAt = :created',
            ExpressionAttributeNames: { '#st': 'state' },
            ExpressionAttributeValues: {
              ':pending': 'pending',
              ':now': now,
              ':created': createdAt,
            },
          },
        },
        memberPut(tableName, member),
        {
          ConditionCheck: {
            TableName: tableName,
            Key: blockBySubKey(request.googleSub),
            ConditionExpression: 'attribute_not_exists(pk)',
          },
        },
        {
          ConditionCheck: {
            TableName: tableName,
            Key: blockByEmailKey(request.emailNorm),
            ConditionExpression: 'attribute_not_exists(pk)',
          },
        },
        memberMark(tableName, digest, request.googleSub),
      ]
    },

    rejectItems(request, createdAt, digest, addr, until, now) {
      const addrTtl = Math.ceil(
        Math.max(until, addr?.memoryUntil ?? 0, addr?.liveInviteUntil ?? 0) / 1000,
      )
      const memory = unchanged('memoryUntil', addr?.memoryUntil)
      const liveInvite = unchanged('liveInviteUntil', addr?.liveInviteUntil)
      const items: TransactItem[] = [
        {
          Update: {
            TableName: tableName,
            Key: requestKey(request.googleSub),
            UpdateExpression:
              'SET #st = :rejected, decidedAt = :nowIso, expiresAt = :until, #ttl = :ttl, gsi1pk = :gpk',
            ConditionExpression: '#st = :pending AND expiresAt > :now AND createdAt = :created',
            ExpressionAttributeNames: { '#st': 'state', '#ttl': 'ttl' },
            ExpressionAttributeValues: {
              ':rejected': 'rejected',
              ':pending': 'pending',
              ':now': now,
              ':created': createdAt,
              ':nowIso': new Date(now).toISOString(),
              ':until': until,
              ':ttl': Math.ceil(until / 1000),
              ':gpk': requestIndexKey('rejected', '', '').gsi1pk,
            },
          },
        },
        {
          Update: {
            TableName: tableName,
            Key: addrKey(digest),
            UpdateExpression: 'SET rejectedUntil = :until, #ttl = :ttl',
            ConditionExpression: `${memory.condition} AND ${liveInvite.condition} AND attribute_not_exists(memberSub)`,
            ExpressionAttributeNames: { '#ttl': 'ttl' },
            ExpressionAttributeValues: {
              ':until': until,
              ':ttl': addrTtl,
              ...memory.values,
              ...liveInvite.values,
            },
          },
        },
      ]
      return items
    },

    async transact(items) {
      await send(new TransactWriteCommand({ TransactItems: items }))
    },

    async updateProfile(googleSub, profile, authTime) {
      try {
        await send(
          new UpdateCommand({
            TableName: tableName,
            ...profileUpdate(requestKey(googleSub), profile, authTime),
          }),
        )
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) throw error
      }
    },
  }
}
