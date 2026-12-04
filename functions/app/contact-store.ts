import {
  TransactionCanceledException,
  TransactionConflictException,
} from '@aws-sdk/client-dynamodb'
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { ContactTopic } from '../../src/shared/contact.js'
import { searchText } from '../../src/shared/search.js'
import { DAY_MS, localDate } from '../../src/shared/time.js'
import {
  contactCountKey,
  messageIndexKey,
  messageKey,
  submissionKey,
} from '../../src/shared/table-keys.js'
import { ignoreConditionFailed, type DocSend } from './dynamo.js'

const DAY_SECONDS = 86_400
const COUNTER_TTL_SECONDS = 3 * DAY_SECONDS
const STALE_CLAIM_MS = 60_000
const CCF = 'ConditionalCheckFailed'
const CONFLICT = 'TransactionConflict'
const CONFLICT_ATTEMPTS = 3
const CONFLICT_BACKOFF_MS = 25

export interface NewMessage {
  id: string
  topic: ContactTopic
  name: string
  email: string
  message: string
  shortLink?: string
  score: number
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

export interface ContactStore {
  claim(id: string, now: number): Promise<'new' | 'pending' | 'done'>
  release(id: string): Promise<void>
  complete(id: string, now: number): Promise<void>
  reserveAssessment(now: number): Promise<boolean>
  store(message: NewMessage, now: number): Promise<'stored' | 'duplicate' | 'cap'>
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
        ignoreConditionFailed(error)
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
        ignoreConditionFailed(error)
      }
    },

    async complete(id, now) {
      try {
        await send(new UpdateCommand(markDone(id, now)))
      } catch (error) {
        ignoreConditionFailed(error)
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
        ignoreConditionFailed(error)
        return false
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
  }
}
