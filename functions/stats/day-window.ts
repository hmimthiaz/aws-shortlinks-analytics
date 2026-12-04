import {
  addDays,
  assertCalendarDate,
  HOUR_MS,
  localDate,
  parseDate,
} from '../../src/shared/time.js'

const MINUTE_MS = 60_000

export type RunMode = 'short' | 'full'

export interface DayWindow {
  date: string
  startMs: number
  endMs: number
  dtFrom: string
  dtTo: string
}

function dayStartMs(date: string, timeZone: string): number {
  const [year, month, day] = parseDate(date)
  const utcMidnight = Date.UTC(year, month - 1, day)
  let low = (utcMidnight - 14 * HOUR_MS) / MINUTE_MS
  let high = (utcMidnight + 12 * HOUR_MS) / MINUTE_MS
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (localDate(mid * MINUTE_MS, timeZone) >= date) {
      high = mid
    } else {
      low = mid + 1
    }
  }
  return low * MINUTE_MS
}

export function dayBounds(date: string, timeZone: string): { startMs: number; endMs: number } {
  assertCalendarDate(date)
  return {
    startMs: dayStartMs(date, timeZone),
    endMs: dayStartMs(addDays(date, 1), timeZone),
  }
}

export function dtHour(ms: number): string {
  return new Date(ms).toISOString().slice(0, 13).replace('T', '-')
}

function dtRange(startMs: number, endMs: number, nowMs: number): { dtFrom: string; dtTo: string } {
  return {
    dtFrom: dtHour(startMs - HOUR_MS),
    dtTo: dtHour(Math.min(endMs + 6 * HOUR_MS, nowMs)),
  }
}

export function runDates(mode: RunMode, nowMs: number, timeZone: string): string[] {
  const today = localDate(nowMs, timeZone)
  return mode === 'short' ? [today] : [addDays(today, -1), addDays(today, -2)]
}

export function dayWindow(date: string, timeZone: string, nowMs: number): DayWindow {
  const { startMs, endMs } = dayBounds(date, timeZone)
  return { date, startMs, endMs, ...dtRange(startMs, endMs, nowMs) }
}
