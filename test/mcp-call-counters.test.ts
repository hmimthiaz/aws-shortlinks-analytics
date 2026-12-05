import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DocCommand, DocOutput, DocSend } from '../functions/app/dynamo.js'
import type { McpSite } from '../functions/mcp/context.js'
import { BusyError, createCallCounters, Memo } from '../functions/mcp/limits.js'

const NOW = Date.parse('2026-12-05T10:10:00Z')
const P42 = 'p'.repeat(43)
const P7 = 'q'.repeat(43)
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

type Step = 'ok' | 'conflict' | Error | { Item: Record<string, unknown> }

function setup(steps: Step[] = []) {
  let clock = NOW
  const now = () => clock
  const commands: DocCommand[] = []
  const send: DocSend = vi.fn((command: DocCommand): Promise<DocOutput> => {
    commands.push(command)
    const step = steps.shift() ?? 'ok'
    if (step === 'conflict') return Promise.reject(conflict())
    if (step instanceof Error) return Promise.reject(step)
    if (step === 'ok') return Promise.resolve({})
    return Promise.resolve(step)
  })
  const notify = vi.fn(async () => {})
  const counters = createCallCounters({
    tableName: 'Mcp',
    send,
    site,
    now,
    notify,
    memo: new Memo(now),
  })
  return {
    counters,
    send,
    notify,
    commands,
    setNow: (ms: number) => {
      clock = ms
    },
    update: (i: number) => (commands[i] as UpdateCommand).input,
  }
}

const DAY_RESET = '2026-12-05T20:00:00.000Z'
const HOUR_RESET = '2026-12-05T11:00:00.000Z'

describe('createCallCounters count', () => {
  it('writes the member item first and the site item second', async () => {
    const t = setup()
    expect(await t.counters.count(P42, '42', false)).toEqual({ ok: true })
    expect(t.send).toHaveBeenCalledTimes(2)
    expect(t.commands[0]).toBeInstanceOf(UpdateCommand)
    expect(t.commands[1]).toBeInstanceOf(UpdateCommand)
    const member = t.update(0)
    expect(member.Key).toEqual({ pk: 'MEMBER#42', sk: 'DAY#2026-12-05' })
    expect(member.ExpressionAttributeNames?.['#h']).toBe('h14')
    expect(member.ExpressionAttributeValues).toMatchObject({ ':day': 200, ':hour': 100 })
    expect(t.update(1).Key).toEqual({ pk: 'SITE#2026-12-05', sk: 'CALLS' })
    expect(t.update(1).ExpressionAttributeNames).toMatchObject({ '#n': 'count' })
    expect(t.update(1).ExpressionAttributeValues).toMatchObject({ ':max': 20_000 })
  })

  it('adds the stats counter only for link_stats calls', async () => {
    const t = setup()
    await t.counters.count(P42, '42', true)
    await t.counters.count(P42, '42', false)
    const stats = t.update(0)
    expect(stats.UpdateExpression).toContain('#st')
    expect(stats.ConditionExpression).toContain('#st')
    expect(stats.ExpressionAttributeNames?.['#st']).toBe('stats')
    expect(stats.ExpressionAttributeValues).toMatchObject({ ':stats': 50 })
    const plain = t.update(2)
    expect(plain.ExpressionAttributeNames).not.toHaveProperty('#st')
    expect(plain.UpdateExpression).not.toContain('#st')
    expect(plain.ConditionExpression).not.toContain('#st')
  })

  it('uses aliases only in both expressions', async () => {
    const t = setup()
    await t.counters.count(P42, '42', true)
    for (const i of [0, 1]) {
      const input = t.update(i)
      for (const expression of [input.UpdateExpression, input.ConditionExpression]) {
        expect(expression).not.toMatch(/(?<![#:])\b(calls|stats|ttl)\b/)
      }
    }
  })

  it('refuses the 21st call in a minute without sending', async () => {
    const t = setup()
    for (let i = 0; i < 20; i++)
      expect(await t.counters.count(P42, '42', false)).toEqual({ ok: true })
    expect(t.send).toHaveBeenCalledTimes(40)
    const result = await t.counters.count(P42, '42', false)
    expect(result).toEqual({
      ok: false,
      message: `You have reached the limit of 20 MCP calls a minute. Try again after ${new Date(NOW + 60_000).toISOString()}.`,
      resetAt: NOW + 60_000,
    })
    expect(t.send).toHaveBeenCalledTimes(40)
    expect(t.counters.blocked(P42, false)).toEqual(result)
    expect(t.counters.blocked(P7, false)).toBeUndefined()
  })

  it('remembers the day limit after a failed member write', async () => {
    const t = setup(['conflict', { Item: { calls: 200 } }])
    const result = await t.counters.count(P42, '42', false)
    expect(result).toEqual({
      ok: false,
      message: `You have reached the limit of 200 MCP calls a day. Try again after ${DAY_RESET}.`,
      resetAt: Date.parse(DAY_RESET),
    })
    expect(t.commands[1]).toBeInstanceOf(GetCommand)
    expect((t.commands[1] as GetCommand).input).toMatchObject({
      Key: { pk: 'MEMBER#42', sk: 'DAY#2026-12-05' },
      ConsistentRead: true,
    })
    expect(t.counters.blocked(P42, false)).toEqual(result)
    expect(await t.counters.count(P42, '42', false)).toEqual(result)
    expect(t.send).toHaveBeenCalledTimes(2)
  })

  it('remembers the hour limit until the next local hour', async () => {
    const t = setup(['conflict', { Item: { calls: 50, h14: 100 } }])
    const result = await t.counters.count(P42, '42', false)
    expect(result).toEqual({
      ok: false,
      message: `You have reached the limit of 100 MCP calls an hour. Try again after ${HOUR_RESET}.`,
      resetAt: Date.parse(HOUR_RESET),
    })
    expect(t.counters.blocked(P42, false)).toEqual(result)
    t.setNow(Date.parse('2026-12-05T11:00:01Z'))
    expect(t.counters.blocked(P42, false)).toBeUndefined()
    expect(await t.counters.count(P42, '42', false)).toEqual({ ok: true })
  })

  it('remembers the stats limit for stats calls only', async () => {
    const t = setup(['conflict', { Item: { calls: 50, h14: 10, stats: 50 } }])
    const result = await t.counters.count(P42, '42', true)
    expect(result).toEqual({
      ok: false,
      message: `You have reached the limit of 50 link_stats calls a day. Try again after ${DAY_RESET}.`,
      resetAt: Date.parse(DAY_RESET),
    })
    expect(t.counters.blocked(P42, true)).toEqual(result)
    expect(t.counters.blocked(P42, false)).toBeUndefined()
  })

  it('refuses at the site cap, alerts once and keeps the member count', async () => {
    const t = setup(['ok', 'conflict', 'ok'])
    const result = await t.counters.count(P42, '42', false)
    expect(result).toEqual({
      ok: false,
      message: `example.com has reached its daily limit of MCP calls. Try again after ${DAY_RESET}.`,
      resetAt: Date.parse(DAY_RESET),
    })
    expect(t.send).toHaveBeenCalledTimes(3)
    expect(t.update(2).Key).toEqual({ pk: 'SITE#2026-12-05', sk: 'CALLS' })
    expect(t.update(2).UpdateExpression).toBe('SET alertedAt = :now')
    expect(t.notify).toHaveBeenCalledTimes(1)
    expect(t.notify).toHaveBeenCalledWith(
      expect.stringContaining('daily limit reached'),
      expect.stringContaining('20000'),
    )
    expect(t.counters.blocked(P7, false)).toEqual(result)
    expect(await t.counters.count(P7, '7', false)).toEqual(result)
    expect(t.send).toHaveBeenCalledTimes(3)
  })

  it('remembers refusals under the member key and stores counts under the Google account ID', async () => {
    const t = setup(['conflict', { Item: { calls: 200 } }])
    const result = await t.counters.count(P42, '42', false)
    expect(t.update(0).Key).toEqual({ pk: 'MEMBER#42', sk: 'DAY#2026-12-05' })
    expect(t.counters.blocked(P42, false)).toEqual(result)
    expect(t.counters.blocked('42', false)).toBeUndefined()
  })

  it('throws BusyError when throttled', async () => {
    const throttled = Object.assign(new Error('slow down'), { name: 'ThrottlingException' })
    const t = setup([throttled])
    await expect(t.counters.count(P42, '42', false)).rejects.toBeInstanceOf(BusyError)
  })
})
