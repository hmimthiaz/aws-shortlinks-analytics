import { randomUUID } from 'node:crypto'
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import type { DocSend } from '../../functions/app/dynamo.js'
import { localDate } from '../../functions/stats/day-window.js'
import type { Notify } from '../shared/notify.js'
import { checkLeaseKey, memberDayKey, siteChecksKey, type ItemKey } from '../shared/table-keys.js'

export type Pool = 'member' | 'recheck'

export interface Reservation {
  date: string
  pool: Pool
  googleSub?: string
  calls: number
}

export type ReserveResult =
  { ok: true; reservation: Reservation } | { ok: false; reason: 'daily_limit' }

export interface CheckQuota {
  reserve(input: { pool: Pool; googleSub?: string; calls: number }): Promise<ReserveResult>
  refund(reservation: Reservation, unused: number): Promise<void>
  acquireLease(googleSub: string): Promise<string | undefined>
  releaseLease(googleSub: string, token: string): Promise<void>
}

export interface QuotaDeps {
  tableName: string
  send: DocSend
  limits: {
    linkChecksPerDay: number
    recheckChecksPerDay: number
    linkChecksPerMemberPerDay: number
    checkLockSeconds: number
  }
  timeZone: string
  now: () => number
  notify: Notify
  newToken?: () => string
}

type Which = 'site' | 're-check' | 'member'

const TTL_SECONDS = 3 * 86_400
const DAILY_LIMIT: ReserveResult = { ok: false, reason: 'daily_limit' }

function isConflict(error: unknown): boolean {
  return error instanceof ConditionalCheckFailedException
}

export function dynamoQuota(deps: QuotaDeps): CheckQuota {
  const { tableName, send, limits, timeZone, now, notify } = deps
  const newToken = deps.newToken ?? randomUUID
  const ttl = (): number => Math.floor(now() / 1000) + TTL_SECONDS

  function poolCounter(pool: Pool): string {
    return pool === 'member' ? 'memberCalls' : 'recheckCalls'
  }

  function poolLimit(pool: Pool): number {
    return pool === 'member'
      ? limits.linkChecksPerDay - limits.recheckChecksPerDay
      : limits.recheckChecksPerDay
  }

  async function increment(
    key: ItemKey,
    name: '#calls' | '#checks',
    counter: string,
    calls: number,
    limit: number,
  ): Promise<boolean> {
    try {
      await send(
        new UpdateCommand({
          TableName: tableName,
          Key: key,
          UpdateExpression: `ADD ${name} :n SET #ttl = if_not_exists(#ttl, :ttl)`,
          ConditionExpression: `attribute_not_exists(${name}) OR ${name} <= :max`,
          ExpressionAttributeNames: { [name]: counter, '#ttl': 'ttl' },
          ExpressionAttributeValues: { ':n': calls, ':ttl': ttl(), ':max': limit - calls },
        }),
      )
      return true
    } catch (error) {
      if (isConflict(error)) return false
      throw error
    }
  }

  async function decrement(
    key: ItemKey,
    name: '#calls' | '#checks',
    counter: string,
    amount: number,
  ): Promise<void> {
    await send(
      new UpdateCommand({
        TableName: tableName,
        Key: key,
        UpdateExpression: `ADD ${name} :n`,
        ExpressionAttributeNames: { [name]: counter },
        ExpressionAttributeValues: { ':n': -amount },
      }),
    )
  }

  async function alert(date: string, which: Which, limit: number): Promise<void> {
    try {
      await send(
        new UpdateCommand({
          TableName: tableName,
          Key: siteChecksKey(date),
          UpdateExpression: 'SET alertedAt = :now, #ttl = if_not_exists(#ttl, :ttl)',
          ConditionExpression: 'attribute_not_exists(alertedAt)',
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: { ':now': now(), ':ttl': ttl() },
        }),
      )
    } catch (error) {
      if (isConflict(error)) return
      throw error
    }
    try {
      await notify(
        'Link checks: daily limit reached',
        `The ${which} limit (${limit} Web Risk calls) was reached on ${date}. Link checks are refused until tomorrow.`,
      )
    } catch {
      console.error('Notify failed')
    }
  }

  return {
    async reserve({ pool, googleSub, calls }) {
      if (pool === 'member' && googleSub === undefined) {
        throw new Error('A member reservation needs a googleSub')
      }
      const date = localDate(now(), timeZone)
      const limit = poolLimit(pool)
      const memberLimit = limits.linkChecksPerMemberPerDay
      if (calls > limit || (pool === 'member' && calls > memberLimit)) return DAILY_LIMIT
      const siteKey = siteChecksKey(date)
      const counter = poolCounter(pool)
      if (!(await increment(siteKey, '#calls', counter, calls, limit))) {
        await alert(date, pool === 'member' ? 'site' : 're-check', limit)
        return DAILY_LIMIT
      }
      if (pool !== 'member' || googleSub === undefined) {
        return { ok: true, reservation: { date, pool, calls } }
      }
      const memberKey = memberDayKey(googleSub, date)
      if (!(await increment(memberKey, '#checks', 'checks', calls, memberLimit))) {
        await decrement(siteKey, '#calls', counter, calls)
        await alert(date, 'member', memberLimit)
        return DAILY_LIMIT
      }
      return { ok: true, reservation: { date, pool, googleSub, calls } }
    },

    async refund(reservation, unused) {
      if (unused <= 0) return
      const { date, pool, googleSub, calls } = reservation
      await decrement(siteChecksKey(date), '#calls', poolCounter(pool), unused)
      if (pool !== 'member' || googleSub === undefined) return
      const memberRefund = Math.min(unused, calls - 1)
      if (memberRefund <= 0) return
      await decrement(memberDayKey(googleSub, date), '#checks', 'checks', memberRefund)
    },

    async acquireLease(googleSub) {
      const token = newToken()
      const at = now()
      try {
        await send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...checkLeaseKey(googleSub),
              until: at + limits.checkLockSeconds * 1000,
              token,
            },
            ConditionExpression: 'attribute_not_exists(pk) OR #until <= :now',
            ExpressionAttributeNames: { '#until': 'until' },
            ExpressionAttributeValues: { ':now': at },
          }),
        )
        return token
      } catch (error) {
        if (isConflict(error)) return undefined
        throw error
      }
    },

    async releaseLease(googleSub, token) {
      try {
        await send(
          new DeleteCommand({
            TableName: tableName,
            Key: checkLeaseKey(googleSub),
            ConditionExpression: '#token = :token',
            ExpressionAttributeNames: { '#token': 'token' },
            ExpressionAttributeValues: { ':token': token },
          }),
        )
      } catch (error) {
        if (!isConflict(error)) throw error
      }
    },
  }
}
