import { QueryCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocSend } from '../functions/app/dynamo.js'
import { dynamoReadDays, parseRange, summarize } from '../functions/app/stats-reader.js'
import type { DayTotals } from '../src/shared/day-totals.js'

function day(date: string, over: Partial<DayTotals> = {}): Record<string, unknown> & DayTotals {
  return {
    pk: 'LINK#abc',
    sk: `DAY#${date}`,
    clicks: 0,
    bots: 0,
    countries: {},
    referrers: {},
    devices: {},
    updatedAt: '2026-12-02T00:00:00.000Z',
    ...over,
  }
}

describe('parseRange', () => {
  it('defaults to the last 30 days in the time zone', () => {
    expect(parseRange({}, Date.UTC(2026, 11, 1, 21, 0), 'Asia/Dubai')).toEqual({
      ok: true,
      from: '2026-11-03',
      to: '2026-12-02',
    })
  })

  it('allows 400 days inclusive and rejects 401', () => {
    expect(parseRange({ from: '2026-01-01', to: '2027-02-04' }, 0, 'UTC').ok).toBe(true)
    expect(parseRange({ from: '2026-01-01', to: '2027-02-05' }, 0, 'UTC')).toEqual({
      ok: false,
      message: 'The range is at most 400 days.',
    })
  })

  it('rejects bad dates and inverted ranges', () => {
    expect(parseRange({ from: '2026-02-30' }, 0, 'UTC')).toEqual({
      ok: false,
      message: 'from must be a date (YYYY-MM-DD).',
    })
    expect(parseRange({ to: 'x' }, 0, 'UTC')).toEqual({
      ok: false,
      message: 'to must be a date (YYYY-MM-DD).',
    })
    expect(parseRange({ from: '2026-12-02', to: '2026-12-01' }, 0, 'UTC')).toEqual({
      ok: false,
      message: 'from must not be after to.',
    })
  })
})

describe('dynamoReadDays', () => {
  it('queries the range, pages, and drops foreign items', async () => {
    const send = vi.fn<DocSend>()
    send.mockResolvedValueOnce({
      Items: [day('2026-11-01', { clicks: 1 }), { pk: 'LINK#abc', sk: 'LINK', clicks: 9, bots: 0 }],
      LastEvaluatedKey: { pk: 'LINK#abc', sk: 'DAY#2026-11-01' },
    })
    send.mockResolvedValueOnce({ Items: [day('2026-11-02', { clicks: 2 })] })
    const items = await dynamoReadDays('stats', send)('abc', '2026-11-01', '2026-11-30')
    expect(items.map((i) => i.sk)).toEqual(['DAY#2026-11-01', 'DAY#2026-11-02'])
    const first = send.mock.calls[0]?.[0]
    const second = send.mock.calls[1]?.[0]
    expect(first).toBeInstanceOf(QueryCommand)
    expect((first as QueryCommand).input).toEqual({
      TableName: 'stats',
      KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
      ExpressionAttributeValues: {
        ':pk': 'LINK#abc',
        ':from': 'DAY#2026-11-01',
        ':to': 'DAY#2026-11-30',
      },
    })
    expect((second as QueryCommand).input.ExclusiveStartKey).toEqual({
      pk: 'LINK#abc',
      sk: 'DAY#2026-11-01',
    })
  })
})

describe('summarize', () => {
  it('fills missing days and sums totals', () => {
    const summary = summarize('abc', '2026-11-29', '2026-12-01', [
      day('2026-11-29', { clicks: 3, bots: 1, countries: { AE: 1, other: 5 } }),
      day('2026-12-01', { clicks: 4, bots: 2, countries: { AE: 2, US: 4 } }),
    ])
    expect(summary.days).toEqual([
      { date: '2026-11-29', clicks: 3, bots: 1 },
      { date: '2026-11-30', clicks: 0, bots: 0 },
      { date: '2026-12-01', clicks: 4, bots: 2 },
    ])
    expect(summary.totals.clicks).toBe(7)
    expect(summary.totals.bots).toBe(3)
    expect(summary.totals.countries).toEqual([
      ['US', 4],
      ['AE', 3],
      ['other', 5],
    ])
  })

  it('reports the latest updatedAt and the run times', () => {
    const summary = summarize('abc', '2026-12-01', '2026-12-02', [
      day('2026-12-01', { updatedAt: '2026-12-01T10:15:00.000Z' }),
      day('2026-12-02', { updatedAt: '2026-12-02T04:15:00.000Z' }),
    ])
    expect(summary.updatedAt).toBe('2026-12-02T04:15:00.000Z')
    expect(summary.runTimes).toEqual(['02:15', '08:15', '14:15', '20:15'])
  })

  it('omits updatedAt when no day has totals', () => {
    const summary = summarize('abc', '2026-12-01', '2026-12-02', [])
    expect(summary).not.toHaveProperty('updatedAt')
    expect(summary.runTimes).toHaveLength(4)
  })

  it('folds 25 referrers into 20 plus other', () => {
    const keys = Array.from({ length: 25 }, (_, i) => `r${String(i).padStart(2, '0')}`)
    const summary = summarize('abc', '2026-12-01', '2026-12-02', [
      day('2026-12-01', { referrers: Object.fromEntries(keys.slice(0, 13).map((k) => [k, 1])) }),
      day('2026-12-02', { referrers: Object.fromEntries(keys.slice(13).map((k) => [k, 1])) }),
    ])
    const { referrers } = summary.totals
    expect(referrers).toHaveLength(21)
    expect(referrers[20]).toEqual(['other', 5])
  })
})
