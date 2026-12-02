import { describe, expect, it, vi } from 'vitest'
import type { DayTotals } from '../src/shared/day-totals.js'
import {
  UnprocessedItemsError,
  createWriteTotals,
  matchUnprocessed,
  readRows,
  writeAll,
  type GetPage,
  type ResultPage,
} from '../functions/stats/write-totals.js'

const header = ['code', 'dim', 'key', 'n']
const page1: ResultPage = {
  rows: [header, ['abc', 'clicks', '', '2'], ['abc', 'countries', 'AE', '2']],
  nextToken: 't1',
}
const page2: ResultPage = { rows: [['xyz', 'bots', undefined, '1']] }
const id = 'a1b2c3d4-0000-4000-8000-000000000000'

function pagesGetPage(...pages: ResultPage[]) {
  const fn = vi.fn<GetPage>()
  pages.forEach((p) => fn.mockResolvedValueOnce(p))
  return fn
}

function item(code: string, date = '2026-12-01'): DayTotals {
  return {
    pk: `LINK#${code}`,
    sk: `DAY#${date}`,
    clicks: 0,
    bots: 0,
    countries: {},
    referrers: {},
    devices: {},
    updatedAt: 'x',
  }
}

describe('readRows', () => {
  it('pages through results and skips the header once', async () => {
    const getPage = pagesGetPage(page1, page2)
    const rows = await readRows(getPage, id)
    expect(getPage).toHaveBeenNthCalledWith(1, id, undefined)
    expect(getPage).toHaveBeenNthCalledWith(2, id, 't1')
    expect(rows).toHaveLength(3)
  })

  it('rejects an unexpected header', async () => {
    const getPage = pagesGetPage({ rows: [['code', 'dim', 'key', 'count']] })
    await expect(readRows(getPage, id)).rejects.toThrow('Unexpected result header')
  })
})

describe('createWriteTotals', () => {
  it('folds and writes one item per code', async () => {
    const writeBatch = vi.fn(() => Promise.resolve([] as DayTotals[]))
    const run = createWriteTotals({
      getPage: pagesGetPage(page1, page2),
      writeBatch,
      now: () => 1796163300000,
      sleep: () => Promise.resolve(),
    })
    const result = await run({ date: '2026-12-01', queryExecutionId: id })
    expect(result).toEqual({ date: '2026-12-01', codes: 2 })
    const items = (writeBatch.mock.calls[0] as unknown as [DayTotals[]])[0]
    expect(items).toHaveLength(2)
    const abc = items.find((i) => i.pk === 'LINK#abc')
    expect(abc?.updatedAt).toBe('2026-12-01T22:15:00.000Z')
    expect(abc?.sk).toBe('DAY#2026-12-01')
  })

  it('writes nothing for a header-only result', async () => {
    const writeBatch = vi.fn(() => Promise.resolve([] as DayTotals[]))
    const run = createWriteTotals({
      getPage: pagesGetPage({ rows: [header] }),
      writeBatch,
      now: () => 0,
      sleep: () => Promise.resolve(),
    })
    expect(await run({ date: '2026-12-01', queryExecutionId: id })).toEqual({
      date: '2026-12-01',
      codes: 0,
    })
    expect(writeBatch).not.toHaveBeenCalled()
  })

  it.each([
    { date: '2026-12-01' },
    { date: 'x', queryExecutionId: 'a' },
    { date: '2026-12-01', queryExecutionId: "a' OR 1" },
  ])('rejects invalid input %j', async (input) => {
    const run = createWriteTotals({
      getPage: vi.fn(),
      writeBatch: vi.fn(),
      now: () => 0,
      sleep: () => Promise.resolve(),
    })
    await expect(run(input)).rejects.toThrow('Invalid write input')
  })
})

describe('writeAll', () => {
  it('chunks into batches of 25', async () => {
    const items = Array.from({ length: 60 }, (_, i) => item(`c${i}`))
    const writeBatch = vi.fn(() => Promise.resolve([] as DayTotals[]))
    await writeAll(items, writeBatch, () => Promise.resolve())
    expect(writeBatch.mock.calls.map((c) => (c as unknown as [DayTotals[]])[0].length)).toEqual([
      25, 25, 10,
    ])
  })

  it('retries only unprocessed items', async () => {
    const items = [item('a'), item('b'), item('c')]
    const writeBatch = vi
      .fn<(i: DayTotals[]) => Promise<DayTotals[]>>()
      .mockResolvedValueOnce([items[0]!, items[2]!])
      .mockResolvedValueOnce([])
    const sleep = vi.fn(() => Promise.resolve())
    await writeAll(items, writeBatch, sleep)
    expect(writeBatch).toHaveBeenCalledTimes(2)
    expect(writeBatch.mock.calls[1]![0]).toEqual([items[0], items[2]])
    expect(sleep.mock.calls).toEqual([[100]])
  })

  it('throws UnprocessedItemsError after 5 attempts', async () => {
    const items = [item('a')]
    const writeBatch = vi.fn((i: DayTotals[]) => Promise.resolve(i))
    const sleep = vi.fn(() => Promise.resolve())
    const err = await writeAll(items, writeBatch, sleep).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(UnprocessedItemsError)
    expect((err as Error).name).toBe('UnprocessedItemsError')
    expect(writeBatch).toHaveBeenCalledTimes(5)
    expect(sleep.mock.calls).toEqual([[100], [200], [400], [800]])
  })
})

describe('matchUnprocessed', () => {
  const items = [item('abc'), item('xyz')]

  it('returns the original item', () => {
    const out = matchUnprocessed(items, [
      { PutRequest: { Item: { pk: 'LINK#xyz', sk: 'DAY#2026-12-01', clicks: 0 } } },
    ])
    expect(out[0]).toBe(items[1])
  })

  it.each([
    [{ PutRequest: { Item: { pk: 'LINK#nope', sk: 'DAY#2026-12-01' } } }],
    [{}],
    [{ PutRequest: { Item: { pk: 7, sk: 'DAY#2026-12-01' } } }],
  ])('throws on unknown entry %j', (entry) => {
    expect(() => matchUnprocessed(items, [entry])).toThrow('Unknown unprocessed item')
  })

  it('returns [] for no unprocessed', () => {
    expect(matchUnprocessed(items, [])).toEqual([])
  })
})
