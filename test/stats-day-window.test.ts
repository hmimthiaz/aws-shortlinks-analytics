import { describe, expect, it } from 'vitest'

import { dayBounds, dayWindow, dtHour, runDates } from '../functions/stats/day-window.js'
import { addDays, HOUR_MS, isCalendarDate, localDate, longDay } from '../src/shared/time.js'

describe('dayBounds', () => {
  it('returns a 24 h day in a zone without DST', () => {
    expect(dayBounds('2026-12-01', 'Asia/Dubai')).toEqual({
      startMs: 1796068800000,
      endMs: 1796155200000,
    })
  })

  it('returns a 23 h day on spring forward', () => {
    expect(dayBounds('2026-03-29', 'Europe/London')).toEqual({
      startMs: 1774742400000,
      endMs: 1774825200000,
    })
  })

  it('returns a 25 h day on fall back', () => {
    expect(dayBounds('2026-10-25', 'Europe/London')).toEqual({
      startMs: 1792882800000,
      endMs: 1792972800000,
    })
  })

  it('starts at 01:00 local when midnight is skipped', () => {
    expect(dayBounds('2026-09-06', 'America/Santiago')).toEqual({
      startMs: 1788667200000,
      endMs: 1788750000000,
    })
  })

  it('handles half-hour offsets', () => {
    expect(dayBounds('2026-12-01', 'Asia/Kolkata').startMs).toBe(Date.parse('2026-11-30T18:30:00Z'))
  })

  it('throws on an invalid date', () => {
    expect(() => dayBounds('2026-02-30', 'Asia/Dubai')).toThrow('Invalid date')
  })
})

describe('localDate', () => {
  it('formats the local calendar date in the zone', () => {
    expect(localDate(1796163300000, 'Asia/Dubai')).toBe('2026-12-02')
    expect(localDate(1796163300000, 'Europe/London')).toBe('2026-12-01')
  })
})

describe('longDay', () => {
  it('writes a calendar date in words', () => {
    expect(longDay('2026-12-04')).toBe('4 December 2026')
    expect(longDay('2026-01-31')).toBe('31 January 2026')
  })
})

describe('addDays', () => {
  it('does calendar arithmetic', () => {
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('isCalendarDate', () => {
  it('accepts real dates only', () => {
    expect(isCalendarDate('2026-12-01')).toBe(true)
    expect(isCalendarDate('2026-02-30')).toBe(false)
    expect(isCalendarDate('2026-1-01')).toBe(false)
    expect(isCalendarDate("2026-12-01' OR 1=1")).toBe(false)
  })
})

describe('dtHour', () => {
  it('floors to the UTC hour', () => {
    expect(dtHour(Date.parse('2026-11-30T18:30:00Z') - HOUR_MS)).toBe('2026-11-30-17')
  })
})

describe('runDates', () => {
  it('returns yesterday then the day before for a full run', () => {
    expect(runDates('full', 1796163300000, 'Asia/Dubai')).toEqual(['2026-12-01', '2026-11-30'])
  })

  it('returns today for a short run', () => {
    expect(runDates('short', 1796184900000, 'Asia/Dubai')).toEqual(['2026-12-02'])
  })
})

describe('dayWindow', () => {
  it('caps the scan range at now', () => {
    expect(dayWindow('2026-12-01', 'Asia/Dubai', 1796163300000)).toEqual({
      date: '2026-12-01',
      startMs: 1796068800000,
      endMs: 1796155200000,
      dtFrom: '2026-11-30-19',
      dtTo: '2026-12-01-22',
    })
  })

  it('extends the scan range 6 h past the day end', () => {
    expect(dayWindow('2026-12-01', 'Asia/Dubai', Date.parse('2026-12-05T00:00:00Z')).dtTo).toBe(
      '2026-12-02-02',
    )
  })

  it('covers DST days in London', () => {
    const nowMs = Date.parse('2027-01-01T00:00:00Z')
    const spring = dayWindow('2026-03-29', 'Europe/London', nowMs)
    expect([spring.dtFrom, spring.dtTo]).toEqual(['2026-03-28-23', '2026-03-30-05'])
    const fall = dayWindow('2026-10-25', 'Europe/London', nowMs)
    expect([fall.dtFrom, fall.dtTo]).toEqual(['2026-10-24-22', '2026-10-26-06'])
  })
})
