import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { localDate } from '../../functions/stats/day-window.js'
import type { DocSend } from '../../functions/app/dynamo.js'
import type { RuntimeSettings } from '../shared/settings.js'
import { inviteEmailsKey } from '../shared/table-keys.js'

export interface InviteEmailCap {
  reserve(nowMs: number): Promise<boolean>
  refund(nowMs: number): Promise<void>
}

const TTL_DAYS = 3

export function inviteEmailCap(
  tableName: string,
  send: DocSend,
  s: RuntimeSettings,
): InviteEmailCap {
  const cap = s.limits.inviteEmailsPerDay
  const keyFor = (nowMs: number) => inviteEmailsKey(localDate(nowMs, s.timeZone))
  return {
    async reserve(nowMs) {
      if (cap === 0) {
        return false
      }
      try {
        await send(
          new UpdateCommand({
            TableName: tableName,
            Key: keyFor(nowMs),
            UpdateExpression: 'SET sent = if_not_exists(sent, :zero) + :one, #ttl = :ttl',
            ConditionExpression: 'attribute_not_exists(sent) OR sent < :cap',
            ExpressionAttributeNames: { '#ttl': 'ttl' },
            ExpressionAttributeValues: {
              ':zero': 0,
              ':one': 1,
              ':cap': cap,
              ':ttl': Math.floor(nowMs / 1000) + TTL_DAYS * 86_400,
            },
          }),
        )
        return true
      } catch (error) {
        if (error instanceof ConditionalCheckFailedException) {
          return false
        }
        throw error
      }
    },
    async refund(nowMs) {
      try {
        await send(
          new UpdateCommand({
            TableName: tableName,
            Key: keyFor(nowMs),
            UpdateExpression: 'SET sent = sent - :one',
            ConditionExpression: 'sent > :zero',
            ExpressionAttributeValues: { ':one': 1, ':zero': 0 },
          }),
        )
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) {
          throw error
        }
      }
    },
  }
}
