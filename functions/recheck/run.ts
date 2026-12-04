import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import {
  safetyHold,
  type CheckResult,
  type LinkChecker,
  type Refusal,
} from '../../src/check/check-link.js'
import { linkDisabledAlert } from '../../src/mail/templates.js'
import { linkKey } from '../../src/shared/link-item.js'
import type { Notify } from '../../src/shared/notify.js'
import type { RuntimeSettings } from '../../src/shared/settings.js'
import { jobStateKey } from '../../src/shared/table-keys.js'
import { addDays, DAY_MS, localDate } from '../../src/shared/time.js'
import type { DocSend } from '../app/dynamo.js'

export interface RecheckDeps {
  tableName: string
  send: DocSend
  check: LinkChecker
  settings: RuntimeSettings
  now: () => number
  remainingMs: () => number
  notify: Notify
}

type Stop = 'web_risk' | 'daily_limit' | 'time' | 'max'

export interface RecheckResult {
  processed: number
  disabled: number
  skipped: number
  done: boolean
  stopped?: Stop
}

type Item = Record<string, unknown>
type StartKey = Record<string, unknown> | undefined

interface ScanFilter {
  FilterExpression: string
  ExpressionAttributeNames: Record<string, string>
  ExpressionAttributeValues: Record<string, string>
}

interface Counts {
  processed: number
  disabled: number
  skipped: number
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

function encodeCursor(key: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(key)).toString('base64url')
}

function decodeCursor(cursor: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(cursor, 'base64url').toString()) as Record<string, unknown>
}

function nightlyFilter(deps: RecheckDeps, today: string): ScanFilter {
  const { recheckLookbackDays, recheckIntervalDays } = deps.settings.limits
  return {
    FilterExpression:
      'sk = :link AND #s = :active AND lastClickedOn >= :since AND (attribute_not_exists(lastCheckedAt) OR lastCheckedAt < :due)',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: {
      ':link': 'LINK',
      ':active': 'active',
      ':since': addDays(today, -recheckLookbackDays),
      ':due': iso(deps.now() - recheckIntervalDays * DAY_MS),
    },
  }
}

function allFilter(startedAt: string): ScanFilter {
  return {
    FilterExpression:
      'sk = :link AND #s = :active AND attribute_exists(destination) AND (attribute_not_exists(lastCheckedAt) OR lastCheckedAt < :startedAt)',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: { ':link': 'LINK', ':active': 'active', ':startedAt': startedAt },
  }
}

async function scanPage(
  deps: RecheckDeps,
  filter: ScanFilter,
  startKey: StartKey,
): Promise<{ items: Item[]; next: StartKey }> {
  const out = await deps.send(
    new ScanCommand({
      TableName: deps.tableName,
      ...filter,
      ...(startKey ? { ExclusiveStartKey: startKey } : {}),
    }),
  )
  return { items: out.Items ?? [], next: out.LastEvaluatedKey }
}

async function readState(deps: RecheckDeps, name: string): Promise<Item> {
  const out = await deps.send(
    new GetCommand({ TableName: deps.tableName, Key: jobStateKey(name), ConsistentRead: true }),
  )
  return out.Item ?? {}
}

async function updateState(
  deps: RecheckDeps,
  name: string,
  expression: string,
  values: Record<string, unknown>,
  names?: Record<string, string>,
): Promise<void> {
  await deps.send(
    new UpdateCommand({
      TableName: deps.tableName,
      Key: jobStateKey(name),
      UpdateExpression: expression,
      ExpressionAttributeValues: values,
      ...(names ? { ExpressionAttributeNames: names } : {}),
    }),
  )
}

async function saveNightly(
  deps: RecheckDeps,
  today: string,
  processed: number,
  cursor: StartKey,
): Promise<void> {
  const values = { ':d': today, ':p': processed }
  const names = { '#cursor': 'cursor', '#processed': 'processed' }
  if (cursor) {
    await updateState(
      deps,
      'recheck',
      'SET #cursor = :c, startedOn = :d, #processed = :p',
      { ...values, ':c': encodeCursor(cursor) },
      names,
    )
  } else {
    await updateState(
      deps,
      'recheck',
      'SET startedOn = :d, #processed = :p REMOVE #cursor',
      values,
      names,
    )
  }
}

async function conflicts(run: Promise<unknown>): Promise<boolean> {
  try {
    await run
    return false
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return true
    throw error
  }
}

function linkUpdate(
  deps: RecheckDeps,
  code: string,
  destination: string,
  expression: string,
  values: Record<string, unknown>,
  hold: boolean,
): UpdateCommand {
  return new UpdateCommand({
    TableName: deps.tableName,
    Key: linkKey(code),
    UpdateExpression: expression,
    ConditionExpression:
      '#s = :active AND destination = :dest' +
      (hold ? ' AND attribute_not_exists(safetyDisabled)' : ''),
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: { ...values, ':active': 'active', ':dest': destination },
  })
}

async function disableLink(
  deps: RecheckDeps,
  code: string,
  destination: string,
  result: Extract<CheckResult, { reason: Refusal }>,
  counts: Counts,
): Promise<void> {
  const now = iso(deps.now())
  const { domain, limits } = deps.settings
  const hold = safetyHold(result, now, domain, limits.maxRedirectHops)
  const command = linkUpdate(
    deps,
    code,
    destination,
    'SET safetyDisabled = :hold, #s = :disabled, lastCheckedAt = :now, updatedAt = :now',
    { ':hold': hold, ':disabled': 'disabled', ':now': now },
    true,
  )
  if (await conflicts(deps.send(command))) {
    counts.skipped += 1
    return
  }
  counts.disabled += 1
  const alert = linkDisabledAlert({ code, notice: hold.notice }, deps.settings)
  await deps.notify(alert.subject, alert.text)
}

async function applyResult(
  deps: RecheckDeps,
  item: Item,
  destination: string,
  result: CheckResult,
  counts: Counts,
): Promise<Stop | undefined> {
  const code = String(item.code)
  if (!result.ok) {
    switch (result.reason) {
      case 'check_unavailable':
        return 'web_risk'
      case 'daily_limit':
        return 'daily_limit'
      case 'check_busy':
        throw new Error('Unexpected check_busy in the re-check')
      default:
        counts.processed += 1
        await disableLink(deps, code, destination, result, counts)
        return undefined
    }
  }
  counts.processed += 1
  const now = iso(deps.now())
  const command = result.reached
    ? linkUpdate(
        deps,
        code,
        destination,
        'SET redirectChain = :chain, lastCheckedAt = :now',
        { ':chain': result.chain, ':now': now },
        false,
      )
    : linkUpdate(deps, code, destination, 'SET lastCheckedAt = :now', { ':now': now }, false)
  if (await conflicts(deps.send(command))) counts.skipped += 1
  return undefined
}

async function runChunk(
  deps: RecheckDeps,
  chunk: Item[],
  counts: Counts,
  limit: (inFlight: number) => Stop | undefined,
): Promise<Stop | undefined> {
  let next = 0
  let inFlight = 0
  // A stop from a check result outranks a scheduling stop an idle worker set meanwhile.
  let checkStop: Stop | undefined
  let scheduleStop: Stop | undefined
  const worker = async (): Promise<void> => {
    while (checkStop === undefined && scheduleStop === undefined && next < chunk.length) {
      scheduleStop = limit(inFlight)
      if (scheduleStop) return
      const item = chunk[next]!
      next += 1
      inFlight += 1
      const destination = item.destination as string
      const result = await deps.check({ url: destination, pool: 'recheck' })
      const stop = await applyResult(deps, item, destination, result, counts)
      inFlight -= 1
      checkStop ??= stop
    }
  }
  const workers = Math.min(deps.settings.limits.recheckConcurrency, chunk.length)
  await Promise.all(Array.from({ length: workers }, worker))
  return checkStop ?? scheduleStop
}

function chunks(items: Item[], size: number): Item[][] {
  const out: Item[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

interface Pass {
  filter: ScanFilter
  startKey: StartKey
  counts: Counts
  max?: number
  onPageDone?: (next: StartKey) => Promise<void>
}

async function runPass(
  deps: RecheckDeps,
  pass: Pass,
): Promise<{ stopped?: Stop; pageStart: StartKey; selected: number }> {
  const { limits } = deps.settings
  const margin = limits.checkBudgetMs + limits.webRiskTimeoutMs + limits.responseMarginMs
  const limit = (inFlight: number): Stop | undefined => {
    if (pass.max !== undefined && pass.counts.processed + inFlight >= pass.max) return 'max'
    return deps.remainingMs() < margin ? 'time' : undefined
  }
  let startKey = pass.startKey
  let selected = 0
  do {
    const page = await scanPage(deps, pass.filter, startKey)
    const items = page.items.filter((item) => typeof item.destination === 'string')
    selected += items.length
    for (const chunk of chunks(items, limits.recheckBatchSize)) {
      const stopped = await runChunk(deps, chunk, pass.counts, limit)
      if (stopped) return { stopped, pageStart: startKey, selected }
    }
    startKey = page.next
    await pass.onPageDone?.(startKey)
  } while (startKey)
  return { pageStart: undefined, selected }
}

async function runNightly(deps: RecheckDeps): Promise<RecheckResult> {
  const today = localDate(deps.now(), deps.settings.timeZone)
  const state = await readState(deps, 'recheck')
  const resume = state.startedOn === today && typeof state.cursor === 'string'
  const counts: Counts = {
    processed: resume && typeof state.processed === 'number' ? state.processed : 0,
    disabled: 0,
    skipped: 0,
  }
  const outcome = await runPass(deps, {
    filter: nightlyFilter(deps, today),
    startKey: resume ? decodeCursor(state.cursor as string) : undefined,
    counts,
    max: deps.settings.limits.recheckMaxLinksPerNight,
    onPageDone: (next) => saveNightly(deps, today, counts.processed, next),
  })
  if (outcome.stopped) {
    await saveNightly(deps, today, counts.processed, outcome.pageStart)
    return { ...counts, done: false, stopped: outcome.stopped }
  }
  return { ...counts, done: true }
}

async function runAll(deps: RecheckDeps): Promise<RecheckResult> {
  const state = await readState(deps, 'recheck-all')
  let startedAt = typeof state.startedAt === 'string' ? state.startedAt : undefined
  if (startedAt === undefined) {
    startedAt = iso(deps.now())
    await updateState(deps, 'recheck-all', 'SET startedAt = :now', { ':now': startedAt })
  }
  const counts: Counts = { processed: 0, disabled: 0, skipped: 0 }
  const outcome = await runPass(deps, { filter: allFilter(startedAt), startKey: undefined, counts })
  if (outcome.stopped) return { ...counts, done: false, stopped: outcome.stopped }
  if (outcome.selected > 0) return { ...counts, done: false }
  await updateState(deps, 'recheck-all', 'SET finishedAt = :now REMOVE startedAt', {
    ':now': iso(deps.now()),
  })
  return { ...counts, done: true }
}

export function runRecheck(deps: RecheckDeps, mode: 'nightly' | 'all'): Promise<RecheckResult> {
  return mode === 'all' ? runAll(deps) : runNightly(deps)
}
