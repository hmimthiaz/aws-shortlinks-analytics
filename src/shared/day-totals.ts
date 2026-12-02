import { linkKey } from './link-item.js'

export const TOP_KEYS = 20
export const OTHER_KEY = 'other'

export interface DayTotals {
  pk: string
  sk: string
  clicks: number
  bots: number
  countries: Record<string, number>
  referrers: Record<string, number>
  devices: Record<string, number>
  updatedAt: string // ISO 8601 UTC, time of the run
}

export function dayTotalsKey(code: string, date: string): { pk: string; sk: string } {
  return { pk: linkKey(code).pk, sk: `DAY#${date}` }
}
