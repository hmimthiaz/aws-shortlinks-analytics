import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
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
import {
  contactCountKey,
  messageIndexKey,
  messageKey,
  submissionKey,
} from '../../src/shared/table-keys.js'
import { localDate } from '../stats/day-window.js'
import type { DocSend } from './dynamo.js'

const DAY_SECONDS = 86_400
const DAY_MS = DAY_SECONDS * 1000
const COUNTER_TTL_SECONDS = 3 * DAY_SECONDS
const STALE_CLAIM_MS = 60_000
const CCF = 'ConditionalCheckFailed'

export interface NewMessage {
  id: string
  topic: ContactTopic
  name: string
  email: string
  message: string
  shortLink?: string
  score: number
}

export interface ContactStore {
  claim(id: string, now: number): Promise<'new' | 'pending' | 'done'>
  release(id: string): Promise<void>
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

    async reserveAssessment(now) {
      try {
        await send(
          new UpdateCommand({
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
          }),
        )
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
      try {
        await send(
          new TransactWriteCommand({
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
              {
                Update: {
                  TableName: tableName,
                  Key: submissionKey(message.id),
                  UpdateExpression: 'SET #state = :done, #ttl = :ttl',
                  ConditionExpression: '#state = :pending',
                  ExpressionAttributeNames: { '#state': 'state', '#ttl': 'ttl' },
                  ExpressionAttributeValues: {
                    ':done': 'done',
                    ':pending': 'pending',
                    ':ttl': submissionTtl(now),
                  },
                },
              },
            ],
          }),
        )
        return 'stored'
      } catch (error) {
        if (!(error instanceof TransactionCanceledException)) throw error
        const codes = error.CancellationReasons?.map((reason) => reason.Code) ?? []
        if (codes[1] === CCF) return 'cap'
        if (codes[0] === CCF || codes[2] === CCF) return 'duplicate'
        throw error
      }
    },
  }
}
