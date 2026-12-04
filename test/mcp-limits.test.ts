import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DocCommand, DocOutput, DocSend } from '../functions/app/dynamo.js'
import type { McpSite } from '../functions/mcp/context.js'
import {
  BusyError,
  busyOnThrottle,
  createPreSignInCaps,
  type CapResult,
  Memo,
  WindowLimiter,
} from '../functions/mcp/limits.js'
import { nextLocalDayStart, nextLocalHourStart } from '../src/shared/time.js'

const NOW = Date.parse('2026-12-05T10:10:00Z')
const TZ = 'Asia/Dubai'
const config = loadConfig('test/fixtures/deploy.json')

const site: McpSite = {
  domain: 'example.com',
  mcpHost: 'mcp.example.com',
  appOrigin: 'https://app.example.com',
  timeZone: TZ,
  limits: config.limits,
  callsPerDay: 20_000,
  published: true,
}

const conflict = () => new ConditionalCheckFailedException({ message: 'failed', $metadata: {} })

type Step = 'ok' | 'conflict' | Error

function setup(steps: Step[] = []) {
  let clock = NOW
  const now = () => clock
  const commands: DocCommand[] = []
  const send: DocSend = vi.fn((command: DocCommand): Promise<DocOutput> => {
    commands.push(command)
    const step = steps.shift() ?? 'ok'
    if (step === 'conflict') return Promise.reject(conflict())
    if (step instanceof Error) return Promise.reject(step)
    return Promise.resolve({})
  })
  const notify = vi.fn(async () => {})
  const memo = new Memo(now)
  const caps = createPreSignInCaps({ tableName: 'Mcp', send, site, now, notify, memo })
  return {
    caps,
    send,
    notify,
    commands,
    memo,
    setNow: (ms: number) => {
      clock = ms
    },
    input: (i: number) => (commands[i] as UpdateCommand).input,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('createPreSignInCaps site', () => {
  it('counts a request under the cap with one conditional UpdateItem', async () => {
    const t = setup()
    expect(await t.caps.site('TOKEN')).toEqual({ ok: true })
    expect(t.send).toHaveBeenCalledTimes(1)
    const input = t.input(0)
    expect(t.commands[0]).toBeInstanceOf(UpdateCommand)
    expect(input.Key).toEqual({ pk: 'SITE#2026-12-05', sk: 'TOKEN' })
    expect(input.UpdateExpression).toBe('ADD #n :one SET #ttl = if_not_exists(#ttl, :ttl)')
    expect(input.ConditionExpression).toBe('attribute_not_exists(#n) OR #n < :max')
    expect(input.ExpressionAttributeNames).toEqual({ '#n': 'count', '#ttl': 'ttl' })
    const reset = nextLocalDayStart(NOW, TZ)
    expect(input.ExpressionAttributeValues).toEqual({
      ':one': 1,
      ':max': 20000,
      ':ttl': Math.floor((reset + 2 * 86_400_000) / 1000),
    })
  })

  it('uses the authorize and register limits', async () => {
    const t = setup()
    await t.caps.site('AUTHORIZE')
    await t.caps.site('REGISTER')
    expect(t.input(0).ExpressionAttributeValues?.[':max']).toBe(2000)
    expect(t.input(1).ExpressionAttributeValues?.[':max']).toBe(100)
  })

  it('refuses at the cap, alerts once and memoizes until the reset', async () => {
    const t = setup(['conflict', 'ok'])
    const reset = nextLocalDayStart(NOW, TZ)
    const result: CapResult = await t.caps.site('TOKEN')
    expect(result).toEqual({
      ok: false,
      message: expect.stringMatching(/Too many token requests today/) as string,
      resetAt: reset,
    })
    if (!result.ok) expect(result.message).toContain(new Date(reset).toISOString())
    expect(t.send).toHaveBeenCalledTimes(2)
    const alert = t.input(1)
    expect(alert.Key).toEqual({ pk: 'SITE#2026-12-05', sk: 'TOKEN' })
    expect(alert.UpdateExpression).toBe('SET alertedAt = :now')
    expect(alert.ConditionExpression).toBe('attribute_not_exists(alertedAt)')
    expect(t.notify).toHaveBeenCalledTimes(1)
    expect(t.notify).toHaveBeenCalledWith(
      'MCP token requests paused: daily limit reached',
      expect.stringContaining('until midnight (Asia/Dubai)'),
    )

    for (let i = 0; i < 5; i++) {
      expect(await t.caps.site('TOKEN')).toMatchObject({ ok: false, resetAt: reset })
    }
    expect(t.send).toHaveBeenCalledTimes(2)

    t.setNow(reset)
    expect(await t.caps.site('TOKEN')).toEqual({ ok: true })
    expect(t.send).toHaveBeenCalledTimes(3)
    expect(t.input(2).Key).toEqual({ pk: 'SITE#2026-12-06', sk: 'TOKEN' })
  })

  it('sends no mail when another instance already alerted', async () => {
    const t = setup(['conflict', 'conflict'])
    expect(await t.caps.site('REGISTER')).toMatchObject({ ok: false })
    expect(t.send).toHaveBeenCalledTimes(2)
    expect(t.notify).not.toHaveBeenCalled()
  })

  it('swallows a notify failure', async () => {
    const t = setup(['conflict', 'ok'])
    t.notify.mockRejectedValueOnce(new Error('mail down'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await t.caps.site('AUTHORIZE')).toMatchObject({ ok: false })
    expect(error).toHaveBeenCalledWith('Notify failed')
  })

  it('throws BusyError when the counter table is throttled', async () => {
    const t = setup([Object.assign(new Error('x'), { name: 'ThrottlingException' })])
    await expect(t.caps.site('TOKEN')).rejects.toBeInstanceOf(BusyError)
  })
})

describe('createPreSignInCaps grantHour', () => {
  it('counts per grant and local hour', async () => {
    const t = setup()
    expect(await t.caps.grantHour('g1')).toEqual({ ok: true })
    const input = t.input(0)
    expect(input.Key).toEqual({ pk: 'GRANT#g1', sk: 'HOUR#2026-12-05T14' })
    expect(input.ExpressionAttributeValues?.[':max']).toBe(30)
    const reset = nextLocalHourStart(NOW, TZ)
    expect(input.ExpressionAttributeValues?.[':ttl']).toBe(
      Math.floor((reset + 2 * 86_400_000) / 1000),
    )
  })

  it('refuses at the cap without an alert and memoizes until the hour ends', async () => {
    const t = setup(['conflict'])
    const reset = nextLocalHourStart(NOW, TZ)
    const result = await t.caps.grantHour('g1')
    expect(result).toEqual({
      ok: false,
      message: `Too many token requests for this connection this hour. Try again after ${new Date(reset).toISOString()}.`,
      resetAt: reset,
    })
    expect(t.send).toHaveBeenCalledTimes(1)
    expect(t.notify).not.toHaveBeenCalled()
    for (let i = 0; i < 5; i++) await t.caps.grantHour('g1')
    expect(t.send).toHaveBeenCalledTimes(1)
    expect(await t.caps.grantHour('g2')).toEqual({ ok: true })
    expect(t.send).toHaveBeenCalledTimes(2)
  })
})

describe('createPreSignInCaps warm', () => {
  it('reads memoized refusals without calling send', async () => {
    const t = setup(['conflict', 'ok', 'conflict'])
    expect(t.caps.warm('G')).toBeUndefined()

    const grantRefusal = await t.caps.grantHour('G')
    expect(grantRefusal.ok).toBe(false)
    const calls = vi.mocked(t.send).mock.calls.length
    expect(t.caps.warm('G')).toEqual(grantRefusal)
    expect(t.caps.warm('H')).toBeUndefined()

    t.setNow(nextLocalHourStart(NOW, TZ))
    expect(t.caps.warm('G')).toBeUndefined()
    expect(t.send).toHaveBeenCalledTimes(calls)
  })

  it('returns the TOKEN site refusal first', async () => {
    const t = setup(['conflict', 'ok', 'conflict'])
    const siteRefusal = await t.caps.site('TOKEN')
    expect(siteRefusal.ok).toBe(false)
    await t.caps.grantHour('G')
    const calls = vi.mocked(t.send).mock.calls.length
    expect(t.caps.warm('G')).toEqual(siteRefusal)
    expect(t.caps.warm('H')).toEqual(siteRefusal)
    t.setNow(nextLocalDayStart(NOW, TZ))
    expect(t.caps.warm('G')).toBeUndefined()
    expect(t.send).toHaveBeenCalledTimes(calls)
  })
})

describe('busyOnThrottle', () => {
  it('turns throttling errors into BusyError', async () => {
    for (const name of [
      'ThrottlingException',
      'ProvisionedThroughputExceededException',
      'RequestLimitExceeded',
    ]) {
      await expect(
        busyOnThrottle(Promise.reject(Object.assign(new Error('x'), { name }))),
      ).rejects.toBeInstanceOf(BusyError)
    }
  })

  it('passes other errors and results through', async () => {
    await expect(busyOnThrottle(Promise.resolve(7))).resolves.toBe(7)
    const other = new Error('boom')
    await expect(busyOnThrottle(Promise.reject(other))).rejects.toBe(other)
  })
})

describe('Memo', () => {
  it('returns the reset while it is in the future', () => {
    let clock = 1000
    const memo = new Memo(() => clock)
    expect(memo.until('k')).toBeUndefined()
    memo.set('k', 2000)
    expect(memo.until('k')).toBe(2000)
    clock = 2000
    expect(memo.until('k')).toBeUndefined()
  })
})

describe('WindowLimiter', () => {
  it('allows max takes per fixed window per key', () => {
    let clock = 0
    const limiter = new WindowLimiter(2, 60_000, () => clock)
    expect(limiter.take('a')).toBe(true)
    expect(limiter.take('a')).toBe(true)
    expect(limiter.take('a')).toBe(false)
    expect(limiter.take('b')).toBe(true)
    clock = 60_000
    expect(limiter.take('a')).toBe(true)
  })
})
