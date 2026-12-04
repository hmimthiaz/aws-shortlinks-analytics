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

function clockParts(ms: number, timeZone: string): Record<string, string> {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(ms)
  return Object.fromEntries(parts.map((p) => [p.type, p.value]))
}

export function localHour(ms: number, timeZone: string): string {
  return clockParts(ms, timeZone).hour ?? ''
}

export function nextLocalHourStart(ms: number, timeZone: string): number {
  const { minute, second } = clockParts(ms, timeZone)
  const sinceHourStart =
    (Number(minute) * 60 + Number(second)) * 1000 + (((ms % 1000) + 1000) % 1000)
  return ms - sinceHourStart + HOUR_MS
}

export function nextLocalDayStart(ms: number, timeZone: string): number {
  const today = localDate(ms, timeZone)
  let low = ms
  let high = ms + 26 * HOUR_MS
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2)
    if (localDate(mid, timeZone) === today) {
      low = mid
    } else {
      high = mid
    }
  }
  return high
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
