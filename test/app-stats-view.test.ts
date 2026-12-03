import { describe, expect, it } from 'vitest'
import {
  activePreset,
  barHeight,
  barHeights,
  bestDay,
  botShare,
  howCounted,
  joinTimes,
  keyLabel,
  presetRange,
  queryRange,
  updateLine,
} from '../app/src/stats-view.js'

const RUNS = ['02:15', '08:15', '14:15', '20:15']

describe('howCounted', () => {
  it('returns the nine terms in order with the schedule filled in', () => {
    const rows = howCounted(RUNS, 'Asia/Dubai')
    expect(rows.map(([term]) => term)).toEqual([
      'Clicks',
      'Bot hits',
      'Countries',
      'Referrers',
      'Devices',
      'Top 20',
      'Campaign tags',
      'When it updates',
      'Days',
    ])
    expect(rows[7]?.[1]).toBe(
      '4 times a day, at 02:15, 08:15, 14:15 and 20:15 (Asia/Dubai). Today’s numbers grow through the day; the 02:15 run finalises the day before.',
    )
    expect(rows[8]?.[1]).toBe('Each day runs midnight to midnight in Asia/Dubai time.')
  })
})

describe('updateLine', () => {
  it('omits the last update part without updatedAt', () => {
    expect(updateLine(RUNS, undefined, 'Asia/Dubai')).toBe(
      'Updated 4 times a day · Days are in Asia/Dubai',
    )
  })
  it('includes the last update in the time zone', () => {
    expect(updateLine(RUNS, '2026-12-03T10:15:00Z', 'Asia/Dubai')).toContain(
      'last update 3 Dec 2026, 14:15',
    )
  })
})

describe('helpers', () => {
  it('joins times', () => {
    expect(joinTimes(['02:15'])).toBe('02:15')
    expect(joinTimes(['02:15', '14:15'])).toBe('02:15 and 14:15')
  })
  it('builds preset ranges in the time zone', () => {
    const now = new Date('2026-12-03T22:00:00Z')
    expect(presetRange(7, now, 'Asia/Dubai')).toEqual({ from: '2026-11-28', to: '2026-12-04' })
    expect(presetRange(30, now, 'UTC')).toEqual({ from: '2026-11-04', to: '2026-12-03' })
  })
  it('reads the range from the hash', () => {
    expect(queryRange('#/links/a/stats?from=2026-11-01&to=2026-11-30')).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    })
    expect(queryRange('#/links/a/stats')).toEqual({ from: '', to: '' })
  })
  it('labels keys', () => {
    expect(keyLabel('other', 'countries')).toBe('Other')
    expect(keyLabel('', 'referrers')).toBe('Direct / unknown')
    expect(keyLabel('x.com', 'referrers')).toBe('x.com')
    expect(keyLabel('-', 'referrers')).toBe('Direct / unknown')
    expect(keyLabel('AE', 'countries')).toBe('United Arab Emirates')
    expect(keyLabel('ae', 'countries')).toBe('United Arab Emirates')
    expect(keyLabel('XYZ', 'countries')).toBe('XYZ')
    expect(keyLabel('-', 'countries')).toBe('Unknown')
    expect(keyLabel('mobile', 'devices')).toBe('Mobile')
  })
  it('computes bot share, best day and bar heights', () => {
    expect(botShare(0, 0)).toBe(0)
    expect(botShare(75, 25)).toBe(25)
    expect(bestDay([])).toBeUndefined()
    expect(
      bestDay([
        { date: 'a', clicks: 1, bots: 0 },
        { date: 'b', clicks: 5, bots: 0 },
      ])?.date,
    ).toBe('b')
    expect(barHeights({ date: 'a', clicks: 5, bots: 5 }, 10)).toEqual({ bots: 50, humans: 50 })
    expect(barHeights({ date: 'a', clicks: 5, bots: 5 }, 0)).toEqual({ bots: 0, humans: 0 })
  })
})

describe('barHeight', () => {
  it('scales a counted day against the busiest one', () => {
    expect(barHeight(5, 10)).toBe('50%')
    expect(barHeight(10, 10)).toBe('100%')
  })
  it('keeps a thin bar for a day with nothing counted', () => {
    expect(barHeight(0, 10)).toBe('2px')
    expect(barHeight(3, 0)).toBe('2px')
  })
})

describe('activePreset', () => {
  const now = new Date('2026-12-03T10:00:00Z')
  const none = { from: '', to: '' }
  it('marks 30 days when the URL names no range', () => {
    expect(activePreset(none, { from: '2026-11-04', to: '2026-12-03' }, now, 'UTC')).toBe(30)
  })
  it('marks the preset the shown range matches', () => {
    const week = { from: '2026-11-27', to: '2026-12-03' }
    expect(activePreset(week, week, now, 'UTC')).toBe(7)
  })
  it('marks nothing for a custom range', () => {
    const custom = { from: '2026-11-01', to: '2026-11-30' }
    expect(activePreset(custom, custom, now, 'UTC')).toBeUndefined()
  })
})
