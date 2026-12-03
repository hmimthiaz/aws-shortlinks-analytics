import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { memberDayKey } from '../../src/shared/table-keys.js'
import { localDate } from '../stats/day-window.js'
import type { DocSend } from './dynamo.js'

const TTL_SECONDS = 3 * 86_400

export type LinkReservation = { ok: true; date: string } | { ok: false }

export interface MemberQuota {
  reserveLink(sub: string, now: number): Promise<LinkReservation>
  releaseLink(sub: string, date: string): Promise<void>
}

export interface MemberQuotaDeps {
  tableName: string
  send: DocSend
  limits: { linksPerUserPerDay: number }
  timeZone: string
}

export function dynamoMemberQuota(deps: MemberQuotaDeps): MemberQuota {
  const { tableName, send, limits, timeZone } = deps

  return {
    async reserveLink(sub, now) {
      const date = localDate(now, timeZone)
      try {
        await send(
          new UpdateCommand({
            TableName: tableName,
            Key: memberDayKey(sub, date),
            UpdateExpression: 'ADD links :one SET #ttl = if_not_exists(#ttl, :ttl)',
            ConditionExpression: 'attribute_not_exists(links) OR links < :max',
            ExpressionAttributeNames: { '#ttl': 'ttl' },
            ExpressionAttributeValues: {
              ':one': 1,
              ':max': limits.linksPerUserPerDay,
              ':ttl': Math.ceil(now / 1000) + TTL_SECONDS,
            },
          }),
        )
        return { ok: true, date }
      } catch (error) {
        if (error instanceof ConditionalCheckFailedException) return { ok: false }
        throw error
      }
    },

    async releaseLink(sub, date) {
      try {
        await send(
          new UpdateCommand({
            TableName: tableName,
            Key: memberDayKey(sub, date),
            UpdateExpression: 'ADD links :minus',
            ConditionExpression: 'links > :zero',
            ExpressionAttributeValues: { ':minus': -1, ':zero': 0 },
          }),
        )
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) throw error
      }
    },
  }
}
