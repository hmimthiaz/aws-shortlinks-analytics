export const HOUR_MS = 3_600_000
export const DAY_MS = 24 * HOUR_MS

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function days(n: number): string {
  return n === 1 ? '1 day' : `${n} days`
}

export function parseDate(date: string): [number, number, number] {
  return [Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10))]
}

export function isCalendarDate(date: string): boolean {
  if (!DATE_PATTERN.test(date)) {
    return false
  }
  const [year, month, day] = parseDate(date)
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) === date
}

export function assertCalendarDate(date: string): void {
  if (!isCalendarDate(date)) {
    throw new Error(`Invalid date: ${date}`)
  }
}

const dateFormats = new Map<string, Intl.DateTimeFormat>()
const clockFormats = new Map<string, Intl.DateTimeFormat>()

function cached(
  formats: Map<string, Intl.DateTimeFormat>,
  timeZone: string,
  make: () => Intl.DateTimeFormat,
): Intl.DateTimeFormat {
  let format = formats.get(timeZone)
  if (!format) {
    format = make()
    formats.set(timeZone, format)
  }
  return format
}

export function localDate(ms: number, timeZone: string): string {
  const format = cached(
    dateFormats,
    timeZone,
    () =>
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }),
  )
  const parts = format.formatToParts(ms)
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function localHour(ms: number, timeZone: string): string {
  const format = cached(
    clockFormats,
    timeZone,
    () => new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit' }),
  )
  return format.formatToParts(ms).find((p) => p.type === 'hour')?.value ?? ''
}

function nextChange(ms: number, span: number, key: (at: number) => string): number {
  const now = key(ms)
  let low = ms
  let high = ms + span
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2)
    if (key(mid) === now) {
      low = mid
    } else {
      high = mid
    }
  }
  return high
}

export function nextLocalHourStart(ms: number, timeZone: string): number {
  return nextChange(ms, 3 * HOUR_MS, (at) => localDate(at, timeZone) + localHour(at, timeZone))
}

export function nextLocalDayStart(ms: number, timeZone: string): number {
  return nextChange(ms, 26 * HOUR_MS, (at) => localDate(at, timeZone))
}

export function addDays(date: string, days: number): string {
  assertCalendarDate(date)
  const [year, month, day] = parseDate(date)
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

export function longDay(date: string): string {
  assertCalendarDate(date)
  const [year, month, day] = parseDate(date)
  return `${day} ${MONTHS[month - 1]} ${year}`
}
