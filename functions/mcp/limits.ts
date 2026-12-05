import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { mcpCapAlert } from '../../src/mail/templates.js'
import { grantHourKey, memberCallsKey, siteCountKey } from '../../src/shared/mcp-table-keys.js'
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

  windowEnd(key: string): number {
    return this.windows.get(key)?.endsAt ?? this.now()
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

const ttlAfter = (resetAt: number) => Math.floor((resetAt + 2 * DAY_MS) / 1000)

const refusal = (message: (resetAt: string) => string, resetAt: number): CapResult => ({
  ok: false,
  message: message(new Date(resetAt).toISOString()),
  resetAt,
})

async function countUnder(
  deps: CapDeps,
  key: ItemKey,
  max: number,
  resetAt: number,
): Promise<boolean> {
  try {
    await busyOnThrottle(
      deps.send(
        new UpdateCommand({
          TableName: deps.tableName,
          Key: key,
          UpdateExpression: 'ADD #n :one SET #ttl = if_not_exists(#ttl, :ttl)',
          ConditionExpression: 'attribute_not_exists(#n) OR #n < :max',
          ExpressionAttributeNames: { '#n': 'count', '#ttl': 'ttl' },
          ExpressionAttributeValues: { ':one': 1, ':max': max, ':ttl': ttlAfter(resetAt) },
        }),
      ),
    )
    return true
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false
    throw error
  }
}

async function alertOnce(
  deps: CapDeps,
  key: ItemKey,
  which: SiteCap | 'CALLS',
  limit: number,
  date: string,
): Promise<void> {
  try {
    await busyOnThrottle(
      deps.send(
        new UpdateCommand({
          TableName: deps.tableName,
          Key: key,
          UpdateExpression: 'SET alertedAt = :now',
          ConditionExpression: 'attribute_not_exists(alertedAt)',
          ExpressionAttributeValues: { ':now': deps.now() },
        }),
      ),
    )
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return
    throw error
  }
  try {
    const message = mcpCapAlert({ which, limit, date, timeZone: deps.site.timeZone })
    await deps.notify(message.subject, message.text)
  } catch {
    console.error('Notify failed')
  }
}

export function createPreSignInCaps(deps: CapDeps): PreSignInCaps {
  const { site, now, memo } = deps
  const { limits, timeZone } = site

  function siteLimit(what: SiteCap): number {
    if (what === 'AUTHORIZE') return limits.mcpAuthorizeRequestsPerDay
    if (what === 'REGISTER') return limits.mcpRegistrationsPerDay
    return limits.mcpTokenRequestsPerDay
  }

  const memoKey = (key: ItemKey) => `${key.pk}|${key.sk}`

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
    if (await countUnder(deps, key, max, resetAt)) return OK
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
        () => alertOnce(deps, key, what, siteLimit(what), date),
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

// memberKey keys the in-memory refusals and the minute window (the token's sub, the same on every
// connection of a member); googleSub keys the stored counter item.
export interface CallCounters {
  blocked(memberKey: string, isStats: boolean): CapResult | undefined
  count(memberKey: string, googleSub: string, isStats: boolean): Promise<CapResult>
}

export function createCallCounters(deps: CapDeps): CallCounters {
  const { tableName, send, site, now, memo } = deps
  const { limits, timeZone, domain } = site
  const minute = new WindowLimiter(limits.mcpCallsPerMemberPerMinute, 60_000, now)

  const memberMessage = (n: number, what: string) => (reset: string) =>
    `You have reached the limit of ${n} ${what}. Try again after ${reset}.`
  const minuteMessage = memberMessage(limits.mcpCallsPerMemberPerMinute, 'MCP calls a minute')
  const hourMessage = memberMessage(limits.mcpCallsPerMemberPerHour, 'MCP calls an hour')
  const dayMessage = memberMessage(limits.mcpCallsPerMemberPerDay, 'MCP calls a day')
  const statsMessage = memberMessage(limits.mcpStatsCallsPerMemberPerDay, 'link_stats calls a day')
  const siteMessage = (reset: string) =>
    `${domain} has reached its daily limit of MCP calls. Try again after ${reset}.`

  function remembered(memberKey: string, isStats: boolean, at: number): CapResult | undefined {
    const checks: [string, (reset: string) => string][] = [
      [`m:${memberKey}:minute`, minuteMessage],
      [`m:${memberKey}:day`, dayMessage],
      [`m:${memberKey}:h${localHour(at, timeZone)}`, hourMessage],
    ]
    if (isStats) checks.push([`m:${memberKey}:stats`, statsMessage])
    checks.push(['site:calls', siteMessage])
    for (const [key, message] of checks) {
      const until = memo.until(key)
      if (until !== undefined) return refusal(message, until)
    }
    return undefined
  }

  async function countMember(
    memberKey: string,
    googleSub: string,
    isStats: boolean,
    at: number,
  ): Promise<CapResult> {
    const hour = localHour(at, timeZone)
    const key = memberCallsKey(googleSub, localDate(at, timeZone))
    const dayReset = nextLocalDayStart(at, timeZone)
    const stats = isStats ? ', #st :one' : ''
    const statsCondition = isStats ? ' AND (attribute_not_exists(#st) OR #st < :stats)' : ''
    try {
      await busyOnThrottle(
        send(
          new UpdateCommand({
            TableName: tableName,
            Key: key,
            UpdateExpression: `ADD #c :one, #h :one${stats} SET #ttl = if_not_exists(#ttl, :ttl)`,
            ConditionExpression: `(attribute_not_exists(#c) OR #c < :day) AND (attribute_not_exists(#h) OR #h < :hour)${statsCondition}`,
            ExpressionAttributeNames: {
              '#c': 'calls',
              '#h': `h${hour}`,
              '#ttl': 'ttl',
              ...(isStats ? { '#st': 'stats' } : {}),
            },
            ExpressionAttributeValues: {
              ':one': 1,
              ':day': limits.mcpCallsPerMemberPerDay,
              ':hour': limits.mcpCallsPerMemberPerHour,
              ':ttl': ttlAfter(dayReset),
              ...(isStats ? { ':stats': limits.mcpStatsCallsPerMemberPerDay } : {}),
            },
          }),
        ),
      )
      return OK
    } catch (error) {
      if (!(error instanceof ConditionalCheckFailedException)) throw error
    }
    const { Item: item = {} } = await busyOnThrottle(
      send(new GetCommand({ TableName: tableName, Key: key, ConsistentRead: true })),
    )
    const counted = (name: string) => (typeof item[name] === 'number' ? item[name] : 0)
    if (counted('calls') >= limits.mcpCallsPerMemberPerDay) {
      memo.set(`m:${memberKey}:day`, dayReset)
      return refusal(dayMessage, dayReset)
    }
    if (counted(`h${hour}`) >= limits.mcpCallsPerMemberPerHour) {
      const hourReset = nextLocalHourStart(at, timeZone)
      memo.set(`m:${memberKey}:h${hour}`, hourReset)
      return refusal(hourMessage, hourReset)
    }
    memo.set(`m:${memberKey}:stats`, dayReset)
    return refusal(statsMessage, dayReset)
  }

  async function countSite(at: number): Promise<CapResult> {
    const date = localDate(at, timeZone)
    const key = siteCountKey(date, 'CALLS')
    const resetAt = nextLocalDayStart(at, timeZone)
    if (await countUnder(deps, key, site.callsPerDay, resetAt)) return OK
    memo.set('site:calls', resetAt)
    await alertOnce(deps, key, 'CALLS', site.callsPerDay, date)
    return refusal(siteMessage, resetAt)
  }

  return {
    blocked(memberKey, isStats) {
      return remembered(memberKey, isStats, now())
    },

    async count(memberKey, googleSub, isStats) {
      const at = now()
      if (!minute.take(memberKey)) {
        const resetAt = minute.windowEnd(memberKey)
        memo.set(`m:${memberKey}:minute`, resetAt)
        return refusal(minuteMessage, resetAt)
      }
      const memoized = remembered(memberKey, isStats, at)
      if (memoized) return memoized
      const member = await countMember(memberKey, googleSub, isStats, at)
      if (!member.ok) return member
      return countSite(at)
    },
  }
}
