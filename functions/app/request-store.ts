import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, PutCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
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
import { PAGE_ITEMS } from './link-store.js'
import { memberPut, type MemberItem, type TransactItem } from './member-store.js'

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
}

export interface AddrItem {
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
    startKey?: IndexPageKey,
  ): Promise<{ requests: RequestItem[]; nextKey?: IndexPageKey }>
  getAddr(digest: string): Promise<AddrItem | undefined>
  approveItems(request: RequestItem, now: number): TransactItem[]
  rejectItems(
    request: RequestItem,
    digest: string,
    addr: AddrItem | undefined,
    until: number,
    now: number,
  ): TransactItem[]
  transact(items: TransactItem[]): Promise<void>
}

const KEY_ATTRIBUTES = ['pk', 'sk', 'gsi1pk', 'gsi1sk']

function toRequest(item: Record<string, unknown>): RequestItem {
  const request = { ...item }
  for (const name of KEY_ATTRIBUTES) delete request[name]
  return request as unknown as RequestItem
}

function toAddr(item: Record<string, unknown>): AddrItem {
  const addr = { ...item }
  for (const name of KEY_ATTRIBUTES) delete addr[name]
  return addr
}

export function dynamoRequestStore(tableName: string, send: DocSend): RequestStore {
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

    async listByState(state, startKey) {
      const out = await send(
        new QueryCommand({
          TableName: tableName,
          IndexName: INDEX_NAME,
          KeyConditionExpression: 'gsi1pk = :pk',
          ExpressionAttributeValues: { ':pk': requestIndexKey(state, '', '').gsi1pk },
          ScanIndexForward: false,
          Limit: PAGE_ITEMS,
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
      )
      const nextKey = out.LastEvaluatedKey as IndexPageKey | undefined
      return { requests: (out.Items ?? []).map(toRequest), ...(nextKey ? { nextKey } : {}) }
    },

    async getAddr(digest) {
      const out = await send(
        new GetCommand({ TableName: tableName, Key: addrKey(digest), ConsistentRead: true }),
      )
      return out.Item ? toAddr(out.Item) : undefined
    },

    approveItems(request, now) {
      const member: MemberItem = {
        googleSub: request.googleSub,
        email: request.email,
        emailNorm: request.emailNorm,
        status: 'active',
        joinedAt: new Date(now).toISOString(),
        via: 'request',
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
              ':created': request.createdAt,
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
      ]
    },

    rejectItems(request, digest, addr, until, now) {
      const addrTtl = Math.ceil(
        Math.max(until, addr?.memoryUntil ?? 0, addr?.liveInviteUntil ?? 0) / 1000,
      )
      const items: TransactItem[] = [
        {
          Update: {
            TableName: tableName,
            Key: requestKey(request.googleSub),
            UpdateExpression:
              'SET #st = :rejected, decidedAt = :nowIso, expiresAt = :until, #ttl = :ttl, gsi1pk = :gpk',
            ConditionExpression: '#st = :pending AND createdAt = :created',
            ExpressionAttributeNames: { '#st': 'state', '#ttl': 'ttl' },
            ExpressionAttributeValues: {
              ':rejected': 'rejected',
              ':pending': 'pending',
              ':created': request.createdAt,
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
            ExpressionAttributeNames: { '#ttl': 'ttl' },
            ExpressionAttributeValues: { ':until': until, ':ttl': addrTtl },
          },
        },
      ]
      return items
    },

    async transact(items) {
      await send(new TransactWriteCommand({ TransactItems: items }))
    },
  }
}
