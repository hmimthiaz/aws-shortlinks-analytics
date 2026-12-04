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
