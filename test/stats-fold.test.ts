import { describe, expect, it } from 'vitest'
import { dayTotalsKey } from '../src/shared/day-totals.js'
import { foldDay, parseCountRow, topWithOther, type CountRow } from '../functions/stats/fold.js'

const row = (code: string, dim: string, key: string, n: number): CountRow => ({ code, dim, key, n })
const seq = (prefix: string, count: number, n: (i: number) => number) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`${prefix}${String(i + 1).padStart(2, '0')}`, n(i)]),
  )

describe('dayTotalsKey', () => {
  it('builds pk and sk', () => {
    expect(dayTotalsKey('abc', '2026-12-01')).toEqual({ pk: 'LINK#abc', sk: 'DAY#2026-12-01' })
  })
})

describe('foldDay', () => {
  it('folds rows into one item per code, sorted', () => {
    const rows = [
      row('xyz', 'bots', '', 1),
      row('abc', 'clicks', '', 5),
      row('abc', 'bots', '', 2),
      row('abc', 'countries', 'AE', 3),
      row('abc', 'countries', 'GB', 2),
      row('abc', 'referrers', '-', 4),
      row('abc', 'referrers', 't.co', 1),
      row('abc', 'devices', 'mobile', 4),
      row('abc', 'devices', 'desktop', 1),
    ]
    const at = '2026-12-01T22:15:00.000Z'
    const out = foldDay(rows, '2026-12-01', at)
    expect(out.map((i) => i.pk)).toEqual(['LINK#abc', 'LINK#xyz'])
    expect(out[0]).toEqual({
      pk: 'LINK#abc',
      sk: 'DAY#2026-12-01',
      clicks: 5,
      bots: 2,
      countries: { AE: 3, GB: 2 },
      referrers: { '-': 4, 't.co': 1 },
      devices: { mobile: 4, desktop: 1 },
      updatedAt: at,
    })
    expect(out[1]).toMatchObject({ clicks: 0, bots: 1, countries: {}, referrers: {}, devices: {} })
  })

  it('sums duplicate other rows', () => {
    const out = foldDay(
      [row('abc', 'referrers', 'other', 3), row('abc', 'referrers', 'other', 2)],
      '2026-12-01',
      'x',
    )
    expect(out[0]?.referrers).toEqual({ other: 5 })
  })

  it('guards 25 referrers to 20 plus other', () => {
    const rows = Array.from({ length: 25 }, (_, i) =>
      row('abc', 'referrers', `r${String(i + 1).padStart(2, '0')}`, 1),
    )
    const ref = foldDay(rows, '2026-12-01', 'x')[0]?.referrers ?? {}
    expect(Object.keys(ref)).toHaveLength(21)
    expect(ref.other).toBe(5)
  })

  it('throws on unknown dim or bad code', () => {
    expect(() => foldDay([row('abc', 'weird', '', 1)], 'd', 'x')).toThrow()
    expect(() => foldDay([row('Bad#1', 'clicks', '', 1)], 'd', 'x')).toThrow()
  })
})

describe('topWithOther', () => {
  it('cuts 22 keys to 20 plus other', () => {
    const out = topWithOther(seq('c', 22, (i) => 22 - i))
    expect(Object.keys(out)).toHaveLength(21)
    expect(out.c20).toBe(3)
    expect(out.c21).toBeUndefined()
    expect(out.other).toBe(3)
  })

  it('breaks ties by key', () => {
    expect(topWithOther({ b: 1, a: 1 }, 1)).toEqual({ a: 1, other: 1 })
  })

  it('merges incoming other', () => {
    expect(topWithOther({ x: 5, other: 4, y: 1, z: 1 }, 2)).toEqual({ x: 5, y: 1, other: 5 })
  })

  it('passes 20 keys plus other through unchanged', () => {
    const input = { ...seq('k', 20, () => 1), other: 7 }
    const out = topWithOther(input)
    expect(out).toEqual(input)
    expect(Object.keys(out)).toHaveLength(21)
  })

  it('adds no other when under the limit', () => {
    expect(topWithOther({ a: 2, b: 1 })).toEqual({ a: 2, b: 1 })
  })
})

describe('parseCountRow', () => {
  it('parses cells', () => {
    expect(parseCountRow(['abc', 'countries', undefined, '3'])).toEqual({
      code: 'abc',
      dim: 'countries',
      key: '',
      n: 3,
    })
  })

  it('throws on non-integer n', () => {
    expect(() => parseCountRow(['abc', 'clicks', '', '3.5'])).toThrow()
  })
})
