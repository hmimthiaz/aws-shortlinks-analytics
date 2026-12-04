import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { mcpCapAlert } from '../../src/mail/templates.js'
import { grantHourKey, siteCountKey } from '../../src/shared/mcp-table-keys.js'
import type { Notify } from '../../src/shared/notify.js'
import type { ItemKey } from '../../src/shared/table-keys.js'
import {
  DAY_MS,
  localDate,
  localHour,
  nextLocalDayStart,
  nextLocalHourStart,
} from '../../src/shared/time.js'
import type { DocSend } from '../app/dynamo.js'
import type { McpSite } from './context.js'

export class BusyError extends Error {
  constructor() {
    super('busy, try later')
    this.name = 'BusyError'
  }
}

const THROTTLING = new Set([
  'ThrottlingException',
  'ProvisionedThroughputExceededException',
  'RequestLimitExceeded',
])

export async function busyOnThrottle<T>(run: Promise<T>): Promise<T> {
  try {
    return await run
  } catch (error) {
    if (error instanceof Error && THROTTLING.has(error.name)) throw new BusyError()
    throw error
  }
}

export class Memo {
  private readonly entries = new Map<string, number>()

  constructor(private readonly now: () => number) {}

  until(key: string): number | undefined {
    const untilMs = this.entries.get(key)
    if (untilMs === undefined) return undefined
    if (untilMs > this.now()) return untilMs
    this.entries.delete(key)
    return undefined
  }

  set(key: string, untilMs: number): void {
    this.entries.set(key, untilMs)
  }
}

export class WindowLimiter {
  private readonly windows = new Map<string, { endsAt: number; count: number }>()

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {}

  take(key: string): boolean {
    const now = this.now()
    for (const [k, w] of this.windows) {
      if (w.endsAt <= now) this.windows.delete(k)
    }
    const window = this.windows.get(key) ?? { endsAt: now + this.windowMs, count: 0 }
    if (window.count >= this.max) return false
    window.count += 1
    this.windows.set(key, window)
    return true
  }
}

export type CapResult = { ok: true } | { ok: false; message: string; resetAt: number }

type SiteCap = 'AUTHORIZE' | 'REGISTER' | 'TOKEN'

export interface PreSignInCaps {
  site(what: SiteCap): Promise<CapResult>
  grantHour(grantId: string): Promise<CapResult>
  warm(grantId: string): CapResult | undefined
}

export interface CapDeps {
  tableName: string
  send: DocSend
  site: McpSite
  now: () => number
  notify: Notify
  memo: Memo
}

const SITE_WHAT: Record<SiteCap, string> = {
  AUTHORIZE: 'sign-in',
  REGISTER: 'registration',
  TOKEN: 'token',
}

const OK: CapResult = { ok: true }

export function createPreSignInCaps(deps: CapDeps): PreSignInCaps {
  const { tableName, send, site, now, notify, memo } = deps
  const { limits, timeZone } = site

  function siteLimit(what: SiteCap): number {
    if (what === 'AUTHORIZE') return limits.mcpAuthorizeRequestsPerDay
    if (what === 'REGISTER') return limits.mcpRegistrationsPerDay
    return limits.mcpTokenRequestsPerDay
  }

  async function count(key: ItemKey, max: number, resetAt: number): Promise<boolean> {
    try {
      await busyOnThrottle(
        send(
          new UpdateCommand({
            TableName: tableName,
            Key: key,
            UpdateExpression: 'ADD #n :one SET #ttl = if_not_exists(#ttl, :ttl)',
            ConditionExpression: 'attribute_not_exists(#n) OR #n < :max',
            ExpressionAttributeNames: { '#n': 'count', '#ttl': 'ttl' },
            ExpressionAttributeValues: {
              ':one': 1,
              ':max': max,
              ':ttl': Math.floor((resetAt + 2 * DAY_MS) / 1000),
            },
          }),
        ),
      )
      return true
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return false
      throw error
    }
  }

  async function alert(key: ItemKey, what: SiteCap, date: string): Promise<void> {
    try {
      await busyOnThrottle(
        send(
          new UpdateCommand({
            TableName: tableName,
            Key: key,
            UpdateExpression: 'SET alertedAt = :now',
            ConditionExpression: 'attribute_not_exists(alertedAt)',
            ExpressionAttributeValues: { ':now': now() },
          }),
        ),
      )
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return
      throw error
    }
    try {
      const message = mcpCapAlert({ which: what, limit: siteLimit(what), date, timeZone })
      await notify(message.subject, message.text)
    } catch {
      console.error('Notify failed')
    }
  }

  const memoKey = (key: ItemKey) => `${key.pk}|${key.sk}`

  const refusal = (message: (resetAt: string) => string, resetAt: number): CapResult => ({
    ok: false,
    message: message(new Date(resetAt).toISOString()),
    resetAt,
  })

  const siteMessage = (what: SiteCap) => (reset: string) =>
    `Too many ${SITE_WHAT[what]} requests today. Try again after ${reset}.`

  const grantHourMessage = (reset: string) =>
    `Too many token requests for this connection this hour. Try again after ${reset}.`

  function grantHourCapKey(grantId: string, at: number): ItemKey {
    return grantHourKey(grantId, localDate(at, timeZone), localHour(at, timeZone))
  }

  function remembered(key: ItemKey, message: (resetAt: string) => string): CapResult | undefined {
    const until = memo.until(memoKey(key))
    return until === undefined ? undefined : refusal(message, until)
  }

  async function capped(
    key: ItemKey,
    max: number,
    nextReset: () => number,
    message: (resetAt: string) => string,
    onHit?: () => Promise<void>,
  ): Promise<CapResult> {
    const memoized = remembered(key, message)
    if (memoized) return memoized
    const resetAt = nextReset()
    if (await count(key, max, resetAt)) return OK
    memo.set(memoKey(key), resetAt)
    await onHit?.()
    return refusal(message, resetAt)
  }

  return {
    site(what) {
      const at = now()
      const date = localDate(at, timeZone)
      const key = siteCountKey(date, what)
      return capped(
        key,
        siteLimit(what),
        () => nextLocalDayStart(at, timeZone),
        siteMessage(what),
        () => alert(key, what, date),
      )
    },

    grantHour(grantId) {
      const at = now()
      return capped(
        grantHourCapKey(grantId, at),
        limits.mcpTokenRequestsPerGrantPerHour,
        () => nextLocalHourStart(at, timeZone),
        grantHourMessage,
      )
    },

    warm(grantId) {
      const at = now()
      return (
        remembered(siteCountKey(localDate(at, timeZone), 'TOKEN'), siteMessage('TOKEN')) ??
        remembered(grantHourCapKey(grantId, at), grantHourMessage)
      )
    },
  }
}
