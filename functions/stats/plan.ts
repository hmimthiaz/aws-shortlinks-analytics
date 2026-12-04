import { buildCountSql } from './count-sql.js'
import { isCalendarDate, localDate } from '../../src/shared/time.js'
import { dayWindow, runDates, type DayWindow, type RunMode } from './day-window.js'

export interface PlanEnv {
  timeZone: string
  database: string
  table: string
}

export interface DayPlan extends DayWindow {
  sql: string
}

export interface PlanOutput {
  days: DayPlan[]
}

function invalid(reason: string): Error {
  return new Error(`Invalid stats input: ${reason}`)
}

function parsePlanInput(
  input: unknown,
  nowMs: number,
  timeZone: string,
): { mode: RunMode; date?: string } {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw invalid('expected an object')
  }
  const record = input as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'mode' && key !== 'date') throw invalid(`unexpected key ${key}`)
  }
  const mode = record.mode
  if (mode !== 'short' && mode !== 'full') throw invalid('mode must be short or full')
  if (record.date === undefined) return { mode }
  const date = record.date
  if (typeof date !== 'string' || !isCalendarDate(date)) {
    throw invalid('date must be a calendar date')
  }
  if (date > localDate(nowMs, timeZone)) throw invalid('date is in the future')
  return { mode, date }
}

export function createPlan(
  env: PlanEnv,
  now: () => number = Date.now,
): (input: unknown) => PlanOutput {
  return (input) => {
    const nowMs = now()
    const parsed = parsePlanInput(input, nowMs, env.timeZone)
    const dates = parsed.date ? [parsed.date] : runDates(parsed.mode, nowMs, env.timeZone)
    const days = dates.map((date) => {
      const window = dayWindow(date, env.timeZone, nowMs)
      const sql = buildCountSql({
        database: env.database,
        table: env.table,
        startMs: window.startMs,
        endMs: window.endMs,
        dtFrom: window.dtFrom,
        dtTo: window.dtTo,
      })
      return { ...window, sql }
    })
    return { days }
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

let plan: ((input: unknown) => PlanOutput) | undefined

export const handler = (event: unknown): Promise<PlanOutput> =>
  Promise.resolve().then(() => {
    plan ??= createPlan({
      timeZone: requireEnv('TIME_ZONE'),
      database: requireEnv('GLUE_DATABASE'),
      table: requireEnv('ACCESS_LOG_TABLE'),
    })
    return plan(event)
  })
