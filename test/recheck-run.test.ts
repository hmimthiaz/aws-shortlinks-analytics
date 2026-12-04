import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DocCommand, DocOutput } from '../functions/app/dynamo.js'
import { createRecheckHandler } from '../functions/recheck/handler.js'
import { runRecheck, type RecheckDeps } from '../functions/recheck/run.js'
import type { CheckInput, CheckResult } from '../src/check/check-link.js'
import { settingsFromConfig, type RuntimeSettings } from '../src/shared/settings.js'

const NOW_MS = Date.UTC(2026, 11, 3, 22, 45)
const NOW = '2026-12-03T22:45:00.000Z'
const TODAY = '2026-12-04'
const NIGHTLY_FILTER =
  'sk = :link AND #s = :active AND lastClickedOn >= :since AND (attribute_not_exists(lastCheckedAt) OR lastCheckedAt < :due)'
const ALL_FILTER =
  'sk = :link AND #s = :active AND attribute_exists(destination) AND (attribute_not_exists(lastCheckedAt) OR lastCheckedAt < :startedAt)'
const CONDITION = '#s = :active AND destination = :dest'
const PAGE_KEY = { pk: 'LINK#p', sk: 'LINK' }
const RESUME_KEY = { pk: 'LINK#r', sk: 'LINK' }
const encode = (key: object) => Buffer.from(JSON.stringify(key)).toString('base64url')

const config = loadConfig('test/fixtures/deploy.json')
const base = settingsFromConfig(config, { app: `app.${config.domain}` })
const settings: RuntimeSettings = {
  ...base,
  timeZone: 'Asia/Dubai',
  limits: {
    ...base.limits,
    recheckLookbackDays: 7,
    recheckIntervalDays: 7,
    recheckBatchSize: 2,
    recheckConcurrency: 2,
    recheckMaxLinksPerNight: 3,
  },
}
const margin =
  settings.limits.checkBudgetMs +
  settings.limits.webRiskTimeoutMs +
  settings.limits.responseMarginMs

function link(code: string) {
  return {
    pk: `LINK#${code}`,
    sk: 'LINK',
    code,
    status: 'active',
    destination: `https://${code}.test/`,
  }
}

const OK: CheckResult = { ok: true, reached: true, addresses: [], chain: ['x.test/'] }

interface Setup {
  state?: Record<string, unknown>
  pages?: DocOutput[]
  results?: Record<string, CheckResult>
  remainingMs?: number
  updateError?: (input: Record<string, unknown>) => Error | undefined
}

function setup(opts: Setup = {}) {
  const commands: DocCommand[] = []
  const pages = [...(opts.pages ?? [{ Items: [] }])]
  const send = vi.fn((command: DocCommand): Promise<DocOutput> => {
    commands.push(command)
    if (command instanceof GetCommand) {
      return Promise.resolve(opts.state ? { Item: opts.state } : {})
    }
    if (command instanceof ScanCommand) return Promise.resolve(pages.shift() ?? { Items: [] })
    const error = opts.updateError?.(command.input)
    return error ? Promise.reject(error) : Promise.resolve({})
  })
  const checked: string[] = []
  const check = vi.fn((input: CheckInput): Promise<CheckResult> => {
    checked.push(input.url)
    return Promise.resolve(opts.results?.[input.url] ?? OK)
  })
  const notify = vi.fn(() => Promise.resolve())
  const deps: RecheckDeps = {
    tableName: 'T',
    send,
    check,
    settings,
    now: () => NOW_MS,
    remainingMs: () => opts.remainingMs ?? 600_000,
    notify,
  }
  const inputs = (type: typeof ScanCommand | typeof UpdateCommand | typeof GetCommand) =>
    commands
      .filter((c) => c instanceof type)
      .map((c) => c.input as unknown as Record<string, unknown>)
  const linkUpdates = () =>
    inputs(UpdateCommand).filter((i) => (i.Key as { pk: string }).pk.startsWith('LINK#'))
  const stateUpdates = () =>
    inputs(UpdateCommand).filter((i) => (i.Key as { pk: string }).pk.startsWith('JOB#'))
  return { deps, commands, check, checked, notify, inputs, linkUpdates, stateUpdates }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('runRecheck nightly', () => {
  it('scans recently clicked links that are due', async () => {
    const t = setup()
    await runRecheck(t.deps, 'nightly')
    const [scan] = t.inputs(ScanCommand)
    expect(scan).toEqual({
      TableName: 'T',
      FilterExpression: NIGHTLY_FILTER,
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: {
        ':link': 'LINK',
        ':active': 'active',
        ':since': '2026-11-27',
        ':due': '2026-11-26T22:45:00.000Z',
      },
    })
  })

  it('stores the chain when reached and only the check time when unreachable', async () => {
    const t = setup({
      pages: [{ Items: [link('a'), link('b')] }],
      results: {
        'https://b.test/': { ok: true, reached: false, addresses: [], chain: [] },
      },
    })
    const result = await runRecheck(t.deps, 'nightly')
    expect(result).toEqual({ processed: 2, disabled: 0, skipped: 0, done: true })
    expect(t.check).toHaveBeenCalledWith({ url: 'https://a.test/', pool: 'recheck' })
    const [a, b] = t.linkUpdates()
    expect(a).toMatchObject({
      Key: { pk: 'LINK#a', sk: 'LINK' },
      UpdateExpression: 'SET redirectChain = :chain, lastCheckedAt = :now',
      ConditionExpression: CONDITION,
      ExpressionAttributeValues: {
        ':chain': ['x.test/'],
        ':now': NOW,
        ':active': 'active',
        ':dest': 'https://a.test/',
      },
    })
    expect(b).toMatchObject({
      Key: { pk: 'LINK#b', sk: 'LINK' },
      UpdateExpression: 'SET lastCheckedAt = :now',
      ConditionExpression: CONDITION,
    })
    expect(b?.ExpressionAttributeValues).not.toHaveProperty(':chain')
  })

  it('skips items without a destination', async () => {
    const t = setup({ pages: [{ Items: [{ pk: 'LINK#a', sk: 'LINK', code: 'a' }] }] })
    const result = await runRecheck(t.deps, 'nightly')
    expect(t.check).not.toHaveBeenCalled()
    expect(result.processed).toBe(0)
  })

  it('disables a Web Risk listed link with a hold and tells the admin', async () => {
    const t = setup({
      pages: [{ Items: [link('a')] }],
      results: { 'https://a.test/': { ok: false, reason: 'web_risk', threats: ['MALWARE'] } },
    })
    const result = await runRecheck(t.deps, 'nightly')
    expect(result.disabled).toBe(1)
    const [hold] = t.linkUpdates()
    expect(hold).toMatchObject({
      UpdateExpression:
        'SET safetyDisabled = :hold, #s = :disabled, lastCheckedAt = :now, updatedAt = :now',
      ConditionExpression: `${CONDITION} AND attribute_not_exists(safetyDisabled)`,
      ExpressionAttributeValues: {
        ':hold': { source: 'webrisk', threats: ['MALWARE'], at: NOW },
        ':disabled': 'disabled',
        ':now': NOW,
        ':dest': 'https://a.test/',
      },
    })
    expect(t.notify).toHaveBeenCalledTimes(1)
    const [subject, text] = t.notify.mock.calls[0] as unknown as [string, string]
    expect(subject).toBe(`${settings.domain}/a was disabled by the re-check`)
    expect(text).toContain(`The scheduled safety re-check disabled ${settings.domain}/a.`)
    expect(text).toContain('Reason: ')
    expect(text).toContain('/#/admin/links')
    expect(text).not.toContain('a.test')
  })

  it('counts a conflicting write as skipped', async () => {
    const t = setup({
      pages: [{ Items: [link('a')] }],
      updateError: (input) =>
        (input.Key as { pk: string }).pk === 'LINK#a'
          ? new ConditionalCheckFailedException({ message: 'x', $metadata: {} })
          : undefined,
    })
    const result = await runRecheck(t.deps, 'nightly')
    expect(result.skipped).toBe(1)
  })

  it('stops on check_unavailable and saves the page start cursor', async () => {
    const t = setup({
      pages: [
        { Items: [link('z')], LastEvaluatedKey: PAGE_KEY },
        { Items: [link('a'), link('b')] },
      ],
      results: { 'https://b.test/': { ok: false, reason: 'check_unavailable' } },
    })
    const result = await runRecheck(t.deps, 'nightly')
    expect(result).toMatchObject({ done: false, stopped: 'web_risk' })
    expect(t.linkUpdates().map((u) => (u.Key as { pk: string }).pk)).toEqual(['LINK#z', 'LINK#a'])
    const saved = t.stateUpdates().at(-1)
    expect(saved).toMatchObject({
      Key: { pk: 'JOB#recheck', sk: 'STATE' },
      UpdateExpression: 'SET #cursor = :c, startedOn = :d, #processed = :p',
      ExpressionAttributeNames: { '#cursor': 'cursor', '#processed': 'processed' },
      ExpressionAttributeValues: { ':c': encode(PAGE_KEY), ':d': TODAY, ':p': 2 },
    })
  })

  it('stops on daily_limit', async () => {
    const t = setup({
      pages: [{ Items: [link('a')] }],
      results: { 'https://a.test/': { ok: false, reason: 'daily_limit' } },
    })
    const result = await runRecheck(t.deps, 'nightly')
    expect(result).toMatchObject({ processed: 0, done: false, stopped: 'daily_limit' })
    expect(t.linkUpdates()).toHaveLength(0)
  })

  it('never checks more links than the nightly maximum', async () => {
    const t = setup({ pages: [{ Items: ['a', 'b', 'c', 'd', 'e'].map(link) }] })
    const result = await runRecheck(t.deps, 'nightly')
    expect(t.checked).toEqual(['https://a.test/', 'https://b.test/', 'https://c.test/'])
    expect(result).toMatchObject({ processed: 3, done: false, stopped: 'max' })
  })

  it('counts a resumed total towards the nightly maximum', async () => {
    const t = setup({
      state: { startedOn: TODAY, cursor: encode(RESUME_KEY), processed: 2 },
      pages: [{ Items: ['a', 'b'].map(link) }],
    })
    const result = await runRecheck(t.deps, 'nightly')
    expect(t.checked).toEqual(['https://a.test/'])
    expect(result).toMatchObject({ processed: 3, done: false, stopped: 'max' })
  })

  it('stops for time between links inside a chunk and saves the page start', async () => {
    const t = setup({ pages: [{ Items: ['a', 'b'].map(link), LastEvaluatedKey: PAGE_KEY }] })
    t.deps.remainingMs = vi
      .fn()
      .mockReturnValueOnce(600_000)
      .mockReturnValue(margin - 1)
    const result = await runRecheck(t.deps, 'nightly')
    expect(t.checked).toEqual(['https://a.test/'])
    expect(result).toMatchObject({ processed: 1, done: false, stopped: 'time' })
    expect(t.stateUpdates().at(-1)).toMatchObject({
      UpdateExpression: 'SET startedOn = :d, #processed = :p REMOVE #cursor',
      ExpressionAttributeValues: { ':d': TODAY, ':p': 1 },
    })
  })

  it('reports a check stop over a time stop set by an idle worker meanwhile', async () => {
    const t = setup({
      pages: [{ Items: ['a', 'b'].map(link) }],
      results: { 'https://a.test/': { ok: false, reason: 'daily_limit' } },
    })
    t.deps.remainingMs = vi
      .fn()
      .mockReturnValueOnce(600_000)
      .mockReturnValue(margin - 1)
    const result = await runRecheck(t.deps, 'nightly')
    expect(t.checked).toEqual(['https://a.test/'])
    expect(result).toMatchObject({ processed: 0, done: false, stopped: 'daily_limit' })
  })

  it('stops for time before checking anything', async () => {
    const t = setup({ pages: [{ Items: [link('a')] }], remainingMs: margin - 1 })
    const result = await runRecheck(t.deps, 'nightly')
    expect(t.check).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, stopped: 'time' })
  })

  it('resumes from a cursor saved today', async () => {
    const t = setup({ state: { startedOn: TODAY, cursor: encode(RESUME_KEY), processed: 1 } })
    await runRecheck(t.deps, 'nightly')
    expect(t.inputs(ScanCommand)[0]?.ExclusiveStartKey).toEqual(RESUME_KEY)
    expect(t.stateUpdates().at(-1)).toMatchObject({
      UpdateExpression: 'SET startedOn = :d, #processed = :p REMOVE #cursor',
      ExpressionAttributeNames: { '#cursor': 'cursor', '#processed': 'processed' },
      ExpressionAttributeValues: { ':d': TODAY, ':p': 1 },
    })
  })

  it('starts fresh when the cursor is from another day', async () => {
    const t = setup({ state: { startedOn: '2026-12-03', cursor: encode(RESUME_KEY) } })
    await runRecheck(t.deps, 'nightly')
    expect(t.inputs(ScanCommand)[0]).not.toHaveProperty('ExclusiveStartKey')
  })
})

describe('runRecheck all', () => {
  it('records the start, scans with the all filter and ignores the nightly maximum', async () => {
    const t = setup({ pages: [{ Items: ['a', 'b', 'c', 'd', 'e'].map(link) }] })
    const result = await runRecheck(t.deps, 'all')
    const first = t.commands.find((c) => !(c instanceof GetCommand))
    expect(first).toBeInstanceOf(UpdateCommand)
    expect(first?.input).toMatchObject({
      Key: { pk: 'JOB#recheck-all', sk: 'STATE' },
      UpdateExpression: 'SET startedAt = :now',
      ExpressionAttributeValues: { ':now': NOW },
    })
    const [scan] = t.inputs(ScanCommand)
    expect(scan).toMatchObject({
      FilterExpression: ALL_FILTER,
      ExpressionAttributeValues: { ':startedAt': NOW },
    })
    expect(t.checked).toHaveLength(5)
    expect(result).toEqual({ processed: 5, disabled: 0, skipped: 0, done: false })
  })

  it('continues an earlier start from the beginning', async () => {
    const startedAt = '2026-12-03T00:00:00.000Z'
    const t = setup({ state: { startedAt }, pages: [{ Items: [link('a')] }] })
    await runRecheck(t.deps, 'all')
    expect(t.stateUpdates()).toHaveLength(0)
    const [scan] = t.inputs(ScanCommand)
    expect(scan).not.toHaveProperty('ExclusiveStartKey')
    expect(scan?.ExpressionAttributeValues).toMatchObject({ ':startedAt': startedAt })
  })

  it('finishes when every page selects nothing', async () => {
    const t = setup({
      state: { startedAt: '2026-12-03T00:00:00.000Z' },
      pages: [{ Items: [], LastEvaluatedKey: PAGE_KEY }, { Items: [] }],
    })
    const result = await runRecheck(t.deps, 'all')
    expect(t.inputs(ScanCommand)).toHaveLength(2)
    expect(t.stateUpdates()).toEqual([
      expect.objectContaining({
        UpdateExpression: 'SET finishedAt = :now REMOVE startedAt',
        ExpressionAttributeValues: { ':now': NOW },
      }),
    ])
    expect(result).toMatchObject({ done: true, processed: 0 })
  })

  it('is not done when Web Risk is unavailable', async () => {
    const t = setup({
      pages: [{ Items: [link('a')] }],
      results: { 'https://a.test/': { ok: false, reason: 'check_unavailable' } },
    })
    const result = await runRecheck(t.deps, 'all')
    expect(result).toMatchObject({ done: false, stopped: 'web_risk' })
  })
})

describe('recheck handler', () => {
  const context = { getRemainingTimeInMillis: () => 600_000 }

  it('runs nightly for an empty object and all for mode all', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const nightly = setup()
    await createRecheckHandler(() => nightly.deps)({}, context)
    expect(nightly.inputs(ScanCommand)[0]?.FilterExpression).toBe(NIGHTLY_FILTER)
    const all = setup()
    await createRecheckHandler(() => all.deps)({ mode: 'all' }, context)
    expect(all.inputs(ScanCommand)[0]?.FilterExpression).toBe(ALL_FILTER)
  })

  it('rejects other input', async () => {
    const t = setup()
    await expect(createRecheckHandler(() => t.deps)({ mode: 'x' }, context)).rejects.toThrow(
      'Invalid re-check input',
    )
    expect(t.commands).toHaveLength(0)
  })
})
