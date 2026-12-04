import { DeleteCommand, GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import type { ContactTopic } from '../../src/shared/contact.js'
import { INDEX_NAME, MESSAGES_INDEX_PK, messageKey } from '../../src/shared/table-keys.js'
import { ignoreConditionFailed, type DocSend } from './dynamo.js'
import type { IndexPageKey } from './index-cursor.js'
import { andFilters, queryBatch, searchFilter, type BaseQuery, type Filter } from './list-query.js'

const UNREAD_WINDOW = 100
const INDEX_KEY_NAMES = ['pk', 'sk', 'gsi1pk', 'gsi1sk']
const HIDDEN_ATTRIBUTES = ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'search', 'ttl']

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

function liveFilter(now: number): Filter {
  return { expression: 'expiresAt > :now', values: { ':now': now } }
}

export interface MessageStore {
  list(
    startKey: IndexPageKey | undefined,
    options: { topic?: ContactTopic; q?: string; now: number },
  ): Promise<{ messages: MessageItem[]; nextKey?: IndexPageKey }>
  countUnread(now: number): Promise<number>
  get(id: string, now: number): Promise<MessageItem | undefined>
  setRead(id: string, read: boolean, now: number): Promise<boolean>
  remove(id: string): Promise<void>
}

export function dynamoMessageStore(tableName: string, send: DocSend): MessageStore {
  const messagesQuery: BaseQuery = {
    TableName: tableName,
    IndexName: INDEX_NAME,
    KeyConditionExpression: 'gsi1pk = :pk',
    ExpressionAttributeValues: { ':pk': MESSAGES_INDEX_PK },
    ScanIndexForward: false,
  }

  return {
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
        ignoreConditionFailed(error)
        return false
      }
    },

    async remove(id) {
      await send(new DeleteCommand({ TableName: tableName, Key: messageKey(id) }))
    },
  }
}
