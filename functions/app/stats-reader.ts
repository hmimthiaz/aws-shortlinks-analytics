import { QueryCommand } from '@aws-sdk/lib-dynamodb'
import { addDays, isCalendarDate, localDate } from '../../src/shared/time.js'
import { topWithOther } from '../stats/fold.js'
import { dayTotalsKey, OTHER_KEY, type DayTotals } from '../../src/shared/day-totals.js'
import { STATS_RUN_TIMES } from '../../src/shared/stats-schedule.js'
import type { DocSend } from './dynamo.js'

const DEFAULT_RANGE_DAYS = 30
const MAX_RANGE_DAYS = 400

export type RangeResult = { ok: true; from: string; to: string } | { ok: false; message: string }

export function parseRange(
  query: { from?: string; to?: string },
  nowMs: number,
  timeZone: string,
): RangeResult {
  if (query.to !== undefined && !isCalendarDate(query.to)) {
    return { ok: false, message: 'to must be a date (YYYY-MM-DD).' }
  }
  if (query.from !== undefined && !isCalendarDate(query.from)) {
    return { ok: false, message: 'from must be a date (YYYY-MM-DD).' }
  }
  const to = query.to ?? localDate(nowMs, timeZone)
  const from = query.from ?? addDays(to, -(DEFAULT_RANGE_DAYS - 1))
  if (from > to) return { ok: false, message: 'from must not be after to.' }
  if (addDays(from, MAX_RANGE_DAYS - 1) < to) {
    return { ok: false, message: 'The range is at most 400 days.' }
  }
  return { ok: true, from, to }
}

interface DaySummary {
  date: string
  clicks: number
  bots: number
}

type Ranked = [string, number][]

export interface StatsSummary {
  code: string
  from: string
  to: string
  days: DaySummary[]
  updatedAt?: string
  runTimes: readonly string[]
  totals: {
    clicks: number
    bots: number
    countries: Ranked
    referrers: Ranked
    devices: Ranked
  }
}

type MapDim = 'countries' | 'referrers' | 'devices'

function rank(counts: Record<string, number>): Ranked {
  const folded = Object.entries(topWithOther(counts))
  const other = folded.filter(([key]) => key === OTHER_KEY)
  const rest = folded
    .filter(([key]) => key !== OTHER_KEY)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  return [...rest, ...other]
}

export function summarize(
  code: string,
  from: string,
  to: string,
  items: DayTotals[],
): StatsSummary {
  const byDate = new Map(items.map((item) => [item.sk.slice('DAY#'.length), item]))
  const sums: Record<MapDim, Record<string, number>> = { countries: {}, referrers: {}, devices: {} }
  const days: DaySummary[] = []
  let clicks = 0
  let bots = 0
  let updatedAt: string | undefined
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const item = byDate.get(date)
    days.push({ date, clicks: item?.clicks ?? 0, bots: item?.bots ?? 0 })
    if (!item) continue
    if (updatedAt === undefined || item.updatedAt > updatedAt) updatedAt = item.updatedAt
    clicks += item.clicks
    bots += item.bots
    for (const dim of Object.keys(sums) as MapDim[]) {
      for (const [key, n] of Object.entries(item[dim] ?? {})) {
        sums[dim][key] = (sums[dim][key] ?? 0) + n
      }
    }
  }
  return {
    code,
    from,
    to,
    days,
    ...(updatedAt === undefined ? {} : { updatedAt }),
    runTimes: STATS_RUN_TIMES,
    totals: {
      clicks,
      bots,
      countries: rank(sums.countries),
      referrers: rank(sums.referrers),
      devices: rank(sums.devices),
    },
  }
}

export type ReadDays = (code: string, from: string, to: string) => Promise<DayTotals[]>

function isDayTotals(item: Record<string, unknown>): item is Record<string, unknown> & DayTotals {
  return (
    typeof item.sk === 'string' &&
    item.sk.startsWith('DAY#') &&
    typeof item.clicks === 'number' &&
    typeof item.bots === 'number'
  )
}

export function dynamoReadDays(tableName: string, send: DocSend): ReadDays {
  return async (code, from, to) => {
    const items: DayTotals[] = []
    let startKey: Record<string, unknown> | undefined
    do {
      const output = await send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
          ExpressionAttributeValues: {
            ':pk': dayTotalsKey(code, from).pk,
            ':from': `DAY#${from}`,
            ':to': `DAY#${to}`,
          },
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
      )
      items.push(...(output.Items ?? []).filter(isDayTotals))
      startKey = output.LastEvaluatedKey
    } while (startKey)
    return items
  }
}
