import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
  TransactionConflictException,
} from '@aws-sdk/client-dynamodb'
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { ContactTopic } from '../../src/shared/contact.js'
import { searchText } from '../../src/shared/search.js'
import {
  contactCountKey,
  INDEX_NAME,
  MESSAGES_INDEX_PK,
  messageIndexKey,
  messageKey,
  submissionKey,
} from '../../src/shared/table-keys.js'
import { localDate } from '../stats/day-window.js'
import type { DocSend } from './dynamo.js'
import type { IndexPageKey } from './index-cursor.js'
import { andFilters, queryBatch, searchFilter, type BaseQuery, type Filter } from './list-query.js'

const DAY_SECONDS = 86_400
const DAY_MS = DAY_SECONDS * 1000
const COUNTER_TTL_SECONDS = 3 * DAY_SECONDS
const STALE_CLAIM_MS = 60_000
const CCF = 'ConditionalCheckFailed'
const CONFLICT = 'TransactionConflict'
const CONFLICT_ATTEMPTS = 3
const CONFLICT_BACKOFF_MS = 25
const UNREAD_WINDOW = 100
const INDEX_KEY_NAMES = ['pk', 'sk', 'gsi1pk', 'gsi1sk']
const HIDDEN_ATTRIBUTES = ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'search', 'ttl']

export interface NewMessage {
  id: string
  topic: ContactTopic
  name: string
  email: string
  message: string
  shortLink?: string
  score: number
}

export interface MessageItem {
  id: string
  receivedAt: string
  topic: ContactTopic
  name: string
  email: string
  message: string
  shortLink?: string
  score?: number
  read: boolean
  expiresAt: number
}

function toMessage(item: Record<string, unknown>): MessageItem {
  const message = { ...item }
  for (const name of HIDDEN_ATTRIBUTES) delete message[name]
  return message as unknown as MessageItem
}

function cancellationCodes(error: TransactionCanceledException): (string | undefined)[] {
  return error.CancellationReasons?.map((reason) => reason.Code) ?? []
}

// Two submissions at once can collide on the shared daily counter item; DynamoDB then cancels
// one with a conflict, and nothing was written, so the same write is safe to send again.
function isConflict(error: unknown): boolean {
  if (error instanceof TransactionConflictException) return true
  if (!(error instanceof TransactionCanceledException)) return false
  const codes = cancellationCodes(error)
  return codes.includes(CONFLICT) && !codes.includes(CCF)
}

async function retryConflicts<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write()
    } catch (error) {
      if (attempt >= CONFLICT_ATTEMPTS || !isConflict(error)) throw error
      const delay = CONFLICT_BACKOFF_MS * attempt * (0.5 + Math.random())
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

function liveFilter(now: number): Filter {
  return { expression: 'expiresAt > :now', values: { ':now': now } }
}

export interface ContactStore {
  claim(id: string, now: number): Promise<'new' | 'pending' | 'done'>
  release(id: string): Promise<void>
  complete(id: string, now: number): Promise<void>
  reserveAssessment(now: number): Promise<boolean>
  store(message: NewMessage, now: number): Promise<'stored' | 'duplicate' | 'cap'>
  list(
    startKey: IndexPageKey | undefined,
    options: { topic?: ContactTopic; q?: string; now: number },
  ): Promise<{ messages: MessageItem[]; nextKey?: IndexPageKey }>
  countUnread(now: number): Promise<number>
  get(id: string, now: number): Promise<MessageItem | undefined>
  setRead(id: string, read: boolean, now: number): Promise<boolean>
  remove(id: string): Promise<void>
}

interface ContactStoreDeps {
  tableName: string
  send: DocSend
  timeZone: string
  limits: {
    contactAssessmentsPerDay: number
    contactMessagesPerDay: number
    contactMessageDays: number
  }
}

export function dynamoContactStore(deps: ContactStoreDeps): ContactStore {
  const { tableName, send, timeZone, limits } = deps
  const submissionTtl = (now: number): number => Math.ceil(now / 1000) + DAY_SECONDS
  const counterTtl = (now: number): number => Math.ceil(now / 1000) + COUNTER_TTL_SECONDS
  const markDone = (id: string, now: number) => ({
    TableName: tableName,
    Key: submissionKey(id),
    UpdateExpression: 'SET #state = :done, #ttl = :ttl',
    ConditionExpression: '#state = :pending',
    ExpressionAttributeNames: { '#state': 'state', '#ttl': 'ttl' },
    ExpressionAttributeValues: {
      ':done': 'done',
      ':pending': 'pending',
      ':ttl': submissionTtl(now),
    },
  })

  const messagesQuery: BaseQuery = {
    TableName: tableName,
    IndexName: INDEX_NAME,
    KeyConditionExpression: 'gsi1pk = :pk',
    ExpressionAttributeValues: { ':pk': MESSAGES_INDEX_PK },
    ScanIndexForward: false,
  }

  return {
    async claim(id, now) {
      try {
        await send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...submissionKey(id),
              state: 'pending',
              claimedAt: now,
              ttl: submissionTtl(now),
            },
            ConditionExpression:
              'attribute_not_exists(pk) OR (#state = :pending AND claimedAt < :stale)',
            ExpressionAttributeNames: { '#state': 'state' },
            ExpressionAttributeValues: { ':pending': 'pending', ':stale': now - STALE_CLAIM_MS },
          }),
        )
        return 'new'
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) throw error
      }
      const result = await send(
        new GetCommand({ TableName: tableName, Key: submissionKey(id), ConsistentRead: true }),
      )
      return result.Item?.state === 'done' ? 'done' : 'pending'
    },

    async release(id) {
      try {
        await send(
          new DeleteCommand({
            TableName: tableName,
            Key: submissionKey(id),
            ConditionExpression: '#state = :pending',
            ExpressionAttributeNames: { '#state': 'state' },
            ExpressionAttributeValues: { ':pending': 'pending' },
          }),
        )
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) throw error
      }
    },

    async complete(id, now) {
      try {
        await send(new UpdateCommand(markDone(id, now)))
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) throw error
      }
    },

    async reserveAssessment(now) {
      const command = new UpdateCommand({
        TableName: tableName,
        Key: contactCountKey(localDate(now, timeZone)),
        UpdateExpression: 'ADD assessments :one SET #ttl = if_not_exists(#ttl, :ttl)',
        ConditionExpression: 'attribute_not_exists(assessments) OR assessments < :max',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: {
          ':one': 1,
          ':max': limits.contactAssessmentsPerDay,
          ':ttl': counterTtl(now),
        },
      })
      try {
        await retryConflicts(() => send(command))
        return true
      } catch (error) {
        if (error instanceof ConditionalCheckFailedException) return false
        throw error
      }
    },

    async store(message, now) {
      const receivedAt = new Date(now).toISOString()
      const expiresAt = now + limits.contactMessageDays * DAY_MS
      const item = {
        ...messageKey(message.id),
        ...messageIndexKey(receivedAt, message.id),
        id: message.id,
        receivedAt,
        topic: message.topic,
        name: message.name,
        email: message.email,
        message: message.message,
        ...(message.shortLink === undefined ? {} : { shortLink: message.shortLink }),
        score: message.score,
        read: false,
        expiresAt,
        ttl: Math.ceil(expiresAt / 1000),
        search: searchText(message.name, message.email, message.shortLink),
      }
      const command = new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: tableName,
              Item: item,
              ConditionExpression: 'attribute_not_exists(pk)',
            },
          },
          {
            Update: {
              TableName: tableName,
              Key: contactCountKey(localDate(now, timeZone)),
              UpdateExpression: 'ADD messages :one SET #ttl = if_not_exists(#ttl, :ttl)',
              ConditionExpression: 'attribute_not_exists(messages) OR messages < :max',
              ExpressionAttributeNames: { '#ttl': 'ttl' },
              ExpressionAttributeValues: {
                ':one': 1,
                ':max': limits.contactMessagesPerDay,
                ':ttl': counterTtl(now),
              },
            },
          },
          { Update: markDone(message.id, now) },
        ],
      })
      try {
        await retryConflicts(() => send(command))
        return 'stored'
      } catch (error) {
        if (!(error instanceof TransactionCanceledException)) throw error
        const codes = cancellationCodes(error)
        if (codes[1] === CCF) return 'cap'
        if (codes[0] === CCF || codes[2] === CCF) return 'duplicate'
        throw error
      }
    },

    async list(startKey, options) {
      const topic: Filter | undefined =
        options.topic === undefined
          ? undefined
          : {
              expression: '#topic = :topic',
              names: { '#topic': 'topic' },
              values: { ':topic': options.topic },
            }
      const { items, nextKey } = await queryBatch(
        send,
        messagesQuery,
        andFilters(liveFilter(options.now), topic, searchFilter(options.q)),
        INDEX_KEY_NAMES,
        startKey && { ...startKey },
      )
      return {
        messages: items.map(toMessage),
        ...(nextKey ? { nextKey: nextKey as unknown as IndexPageKey } : {}),
      }
    },

    async countUnread(now) {
      const filter = andFilters(liveFilter(now), {
        expression: '#read = :unread',
        names: { '#read': 'read' },
        values: { ':unread': false },
      })
      const out = await send(
        new QueryCommand({
          ...messagesQuery,
          FilterExpression: filter?.expression,
          ExpressionAttributeNames: filter?.names,
          ExpressionAttributeValues: {
            ...messagesQuery.ExpressionAttributeValues,
            ...filter?.values,
          },
          Select: 'COUNT',
          Limit: UNREAD_WINDOW,
        }),
      )
      return out.Count ?? 0
    },

    async get(id, now) {
      const out = await send(
        new GetCommand({ TableName: tableName, Key: messageKey(id), ConsistentRead: true }),
      )
      const item = out.Item
      if (!item || Number(item.expiresAt) <= now) return undefined
      return toMessage(item)
    },

    async setRead(id, read, now) {
      try {
        await send(
          new UpdateCommand({
            TableName: tableName,
            Key: messageKey(id),
            UpdateExpression: 'SET #read = :read',
            ConditionExpression: 'attribute_exists(pk) AND expiresAt > :now',
            ExpressionAttributeNames: { '#read': 'read' },
            ExpressionAttributeValues: { ':read': read, ':now': now },
          }),
        )
        return true
      } catch (error) {
        if (error instanceof ConditionalCheckFailedException) return false
        throw error
      }
    },

    async remove(id) {
      await send(new DeleteCommand({ TableName: tableName, Key: messageKey(id) }))
    },
  }
}
