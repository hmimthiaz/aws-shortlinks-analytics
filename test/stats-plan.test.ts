import { describe, expect, it } from 'vitest'

import { buildCountSql } from '../functions/stats/count-sql.js'
import { createPlan } from '../functions/stats/plan.js'

const env = {
  timeZone: 'Asia/Dubai',
  database: 'shortlinks_example_com',
  table: 'redirect_access',
}
const NIGHT = 1796163300000
const MORNING = 1796184900000

function run(now: number, input: unknown) {
  return createPlan(env, () => now)(input)
}

describe('createPlan', () => {
  it('plans a full run newest day first', () => {
    const { days } = run(NIGHT, { mode: 'full' })
    expect(days).toHaveLength(2)
    const expected = [
      {
        date: '2026-12-01',
        startMs: 1796068800000,
        endMs: 1796155200000,
        dtFrom: '2026-11-30-19',
        dtTo: '2026-12-01-22',
      },
      {
        date: '2026-11-30',
        startMs: 1795982400000,
        endMs: 1796068800000,
        dtFrom: '2026-11-29-19',
        dtTo: '2026-12-01-02',
      },
    ]
    expected.forEach((day, i) => {
      const { sql, ...rest } = days[i]!
      expect(rest).toEqual(day)
      expect(sql).toBe(buildCountSql({ ...env, ...day }))
    })
  })

  it('plans a short run for today', () => {
    const { days } = run(MORNING, { mode: 'short' })
    expect(days).toHaveLength(1)
    const { sql, ...rest } = days[0]!
    expect(rest).toEqual({
      date: '2026-12-02',
      startMs: 1796155200000,
      endMs: 1796241600000,
      dtFrom: '2026-12-01-19',
      dtTo: '2026-12-02-04',
    })
    expect(sql).toContain('shortlinks_example_com')
  })

  it('lets date override mode', () => {
    expect(run(MORNING, { mode: 'short', date: '2026-11-15' }).days.map((d) => d.date)).toEqual([
      '2026-11-15',
    ])
    expect(run(MORNING, { mode: 'full', date: '2026-12-02' }).days.map((d) => d.date)).toEqual([
      '2026-12-02',
    ])
  })

  it.each([
    null,
    'full',
    {},
    { mode: 'weekly' },
    { mode: 'full', date: '2026-02-30' },
    { mode: 'full', date: "2026-12-01' OR 1=1 --" },
    { mode: 'full', date: '2026-12-03' },
    { mode: 'full', date: 20261201 },
    { mode: 'full', extra: 1 },
  ])('rejects %j', (input) => {
    expect(() => run(MORNING, input)).toThrow('Invalid stats input')
  })

  it('throws on an invalid database name', () => {
    const plan = createPlan({ ...env, database: 'bad-name' }, () => MORNING)
    expect(() => plan({ mode: 'short' })).toThrow()
  })
})
