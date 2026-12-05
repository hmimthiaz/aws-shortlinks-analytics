import { describe, expect, it, vi } from 'vitest'
import { localHour, nextLocalDayStart, nextLocalHourStart } from '../src/shared/time.js'

const at = (iso: string): number => Date.parse(iso)

describe('localHour', () => {
  it('names the clock hour in the zone', () => {
    expect(localHour(at('2026-12-05T10:10:00Z'), 'Asia/Dubai')).toBe('14')
  })

  it('shares one bucket for the repeated hour at a DST change', () => {
    expect(localHour(at('2026-10-25T00:30:00Z'), 'Europe/London')).toBe('01')
    expect(localHour(at('2026-10-25T01:30:00Z'), 'Europe/London')).toBe('01')
  })
})

describe('nextLocalHourStart', () => {
  it('resets at :30 UTC in a half-hour zone', () => {
    expect(nextLocalHourStart(at('2026-12-05T10:10:00Z'), 'Asia/Kolkata')).toBe(
      at('2026-12-05T10:30:00.000Z'),
    )
  })

  it('waits for the end of the repeated hour at a DST change', () => {
    expect(nextLocalHourStart(at('2026-11-01T05:30:00Z'), 'America/New_York')).toBe(
      at('2026-11-01T07:00:00.000Z'),
    )
  })

  it('moves to the next hour from an exact hour start', () => {
    expect(nextLocalHourStart(at('2026-12-05T10:00:00Z'), 'UTC')).toBe(
      at('2026-12-05T11:00:00.000Z'),
    )
  })
})

describe('nextLocalDayStart', () => {
  it('finds local midnight in Dubai', () => {
    expect(nextLocalDayStart(at('2026-12-05T10:10:00Z'), 'Asia/Dubai')).toBe(
      at('2026-12-05T20:00:00.000Z'),
    )
  })

  it('handles a 23-hour day', () => {
    expect(nextLocalDayStart(at('2026-03-29T12:00:00Z'), 'Europe/London')).toBe(
      at('2026-03-29T23:00:00.000Z'),
    )
  })

  it('handles a 25-hour day', () => {
    expect(nextLocalDayStart(at('2026-10-25T12:00:00Z'), 'Europe/London')).toBe(
      at('2026-10-26T00:00:00.000Z'),
    )
  })
})

describe('formatter reuse', () => {
  it('builds at most one formatter of each kind per zone', () => {
    const spy = vi.spyOn(Intl, 'DateTimeFormat')
    try {
      for (let i = 0; i < 3; i++) {
        nextLocalDayStart(at('2026-12-05T10:10:00Z'), 'Pacific/Chatham')
        nextLocalHourStart(at('2026-12-05T10:10:00Z'), 'Pacific/Chatham')
      }
      expect(spy.mock.calls.length).toBeLessThanOrEqual(2)
    } finally {
      spy.mockRestore()
    }
  })
})
