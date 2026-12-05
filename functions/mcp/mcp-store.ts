import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { clientDocKey, clientKey, pendingRequestKey } from '../../src/shared/mcp-table-keys.js'
import type { PendingRequest } from '../../src/shared/mcp-oauth.js'
import { ignoreConditionFailed, type DocCommand, type DocSend } from '../app/dynamo.js'
import { busyOnThrottle } from './limits.js'
import { DAY_MS } from '../../src/shared/time.js'

const CLIENT_LIFE_MS = 30 * DAY_MS
const CLIENT_DOC_LIFE_MS = DAY_MS

export interface RegisteredClient {
  clientId: string
  clientName: string
  redirectUris: string[]
  createdAt: string
  expiresAt: number
}

export interface ClientDoc {
  clientId: string
  clientName: string
  redirectUris: string[]
}

export interface McpStore {
  putPending(request: PendingRequest): Promise<void>
  putClient(client: Omit<RegisteredClient, 'expiresAt'>, now: number): Promise<void>
  getClient(clientId: string, now: number): Promise<RegisteredClient | undefined>
  touchClient(clientId: string, now: number): Promise<void>
  getClientDoc(urlHash: string, now: number): Promise<ClientDoc | undefined>
  putClientDoc(urlHash: string, doc: ClientDoc, now: number): Promise<void>
}

const epochSeconds = (ms: number) => Math.ceil(ms / 1000)

export function dynamoMcpStore(tableName: string, rawSend: DocSend): McpStore {
  const send = (command: DocCommand) => busyOnThrottle(rawSend(command))
  return {
    async putPending(request) {
      await send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...pendingRequestKey(request.requestId),
            ...request,
            ttl: epochSeconds(request.expiresAt),
          },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      )
    },

    async putClient(client, now) {
      const expiresAt = now + CLIENT_LIFE_MS
      await send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...clientKey(client.clientId),
            ...client,
            expiresAt,
            ttl: epochSeconds(expiresAt),
          },
        }),
      )
    },

    async getClient(clientId, now) {
      const out = await send(
        new GetCommand({ TableName: tableName, Key: clientKey(clientId), ConsistentRead: true }),
      )
      const item = out.Item
      if (!item || (item.expiresAt as number) <= now) return undefined
      return {
        clientId: item.clientId as string,
        clientName: item.clientName as string,
        redirectUris: item.redirectUris as string[],
        createdAt: item.createdAt as string,
        expiresAt: item.expiresAt as number,
      }
    },

    async touchClient(clientId, now) {
      const expiresAt = now + CLIENT_LIFE_MS
      try {
        await send(
          new UpdateCommand({
            TableName: tableName,
            Key: clientKey(clientId),
            UpdateExpression: 'SET #exp = :exp, #ttl = :ttl',
            ConditionExpression: 'attribute_exists(pk) AND #exp > :now',
            ExpressionAttributeNames: { '#exp': 'expiresAt', '#ttl': 'ttl' },
            ExpressionAttributeValues: {
              ':exp': expiresAt,
              ':ttl': epochSeconds(expiresAt),
              ':now': now,
            },
          }),
        )
      } catch (error) {
        ignoreConditionFailed(error)
      }
    },

    async getClientDoc(urlHash, now) {
      const out = await send(new GetCommand({ TableName: tableName, Key: clientDocKey(urlHash) }))
      const item = out.Item
      if (!item || (item.expiresAt as number) <= now) return undefined
      return {
        clientId: item.clientId as string,
        clientName: item.clientName as string,
        redirectUris: item.redirectUris as string[],
      }
    },

    async putClientDoc(urlHash, doc, now) {
      const expiresAt = now + CLIENT_DOC_LIFE_MS
      await send(
        new PutCommand({
          TableName: tableName,
          Item: { ...clientDocKey(urlHash), ...doc, expiresAt, ttl: epochSeconds(expiresAt) },
        }),
      )
    },
  }
}
