export const HOUR_MS = 3_600_000
export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

const MINUTE_MS = 60_000

export type RunMode = 'short' | 'full'

export interface DayWindow {
  date: string
  startMs: number
  endMs: number
  dtFrom: string
  dtTo: string
}

function parseDate(date: string): [number, number, number] {
  return [Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10))]
}

function assertCalendarDate(date: string): void {
  if (!isCalendarDate(date)) {
    throw new Error(`Invalid date: ${date}`)
  }
}

export function isCalendarDate(date: string): boolean {
  if (!DATE_PATTERN.test(date)) {
    return false
  }
  const [year, month, day] = parseDate(date)
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) === date
}

export function localDate(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(ms)
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function addDays(date: string, days: number): string {
  assertCalendarDate(date)
  const [year, month, day] = parseDate(date)
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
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

export function dtRange(
  startMs: number,
  endMs: number,
  nowMs: number,
): { dtFrom: string; dtTo: string } {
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
