import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import { GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DayTotals } from '../src/shared/day-totals.js'
import {
  LIVE_LINK_CONDITION,
  UnprocessedItemsError,
  createWriteTotals,
  dynamoStampClicked,
  dynamoWriteCode,
  readRows,
  writeAll,
  type GetPage,
  type ResultPage,
  type Send,
  type StampClicked,
  type WriteCode,
  type WriteOutcome,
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

function canceled(codes: string[]): TransactionCanceledException {
  return new TransactionCanceledException({
    message: 'Transaction cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  })
}

const noSleep = () => Promise.resolve()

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
  function deps(writeCode: WriteCode, pages: ResultPage[]) {
    const stampClicked = vi.fn<StampClicked>(() => Promise.resolve())
    const write = vi.fn(writeCode)
    const run = createWriteTotals({
      getPage: pagesGetPage(...pages),
      writeCode: write,
      stampClicked,
      now: () => 1796163300000,
      sleep: noSleep,
    })
    return { run, write, stampClicked }
  }

  it('writes one item per code and stamps clicked codes', async () => {
    const { run, write, stampClicked } = deps(() => Promise.resolve('written'), [page1, page2])
    const result = await run({ date: '2026-12-01', queryExecutionId: id })
    expect(result).toEqual({ date: '2026-12-01', codes: 2, written: 2, skipped: 0 })
    const items = write.mock.calls.map((c) => c[0])
    expect(items).toHaveLength(2)
    const abc = items.find((i) => i.pk === 'LINK#abc')
    expect(abc?.updatedAt).toBe('2026-12-01T22:15:00.000Z')
    expect(abc?.sk).toBe('DAY#2026-12-01')
    expect(stampClicked.mock.calls).toEqual([['abc', '2026-12-01']])
  })

  it('does not stamp a skipped code', async () => {
    const { run, stampClicked } = deps(
      (i) => Promise.resolve(i.pk === 'LINK#abc' ? 'skipped' : 'written'),
      [page1, page2],
    )
    const result = await run({ date: '2026-12-01', queryExecutionId: id })
    expect(result).toEqual({ date: '2026-12-01', codes: 2, written: 1, skipped: 1 })
    expect(stampClicked).not.toHaveBeenCalled()
  })

  it('writes nothing for a header-only result', async () => {
    const { run, write, stampClicked } = deps(
      () => Promise.resolve('written'),
      [{ rows: [header] }],
    )
    expect(await run({ date: '2026-12-01', queryExecutionId: id })).toEqual({
      date: '2026-12-01',
      codes: 0,
      written: 0,
      skipped: 0,
    })
    expect(write).not.toHaveBeenCalled()
    expect(stampClicked).not.toHaveBeenCalled()
  })

  it.each([
    { date: '2026-12-01' },
    { date: 'x', queryExecutionId: 'a' },
    { date: '2026-12-01', queryExecutionId: "a' OR 1" },
  ])('rejects invalid input %j', async (input) => {
    const run = createWriteTotals({
      getPage: vi.fn(),
      writeCode: vi.fn(),
      stampClicked: vi.fn(),
      now: () => 0,
      sleep: noSleep,
    })
    await expect(run(input)).rejects.toThrow('Invalid write input')
  })
})

describe('writeAll', () => {
  it('returns only the written items, in order', async () => {
    const [a, b, c] = [item('a'), item('b'), item('c')]
    const writeCode = vi.fn<WriteCode>((i) => Promise.resolve(i === b ? 'skipped' : 'written'))
    expect(await writeAll([a, b, c], writeCode, noSleep)).toEqual([a, c])
    expect(writeCode.mock.calls.map((call) => call[0])).toEqual([a, b, c])
  })

  it('retries a conflicting code with backoff', async () => {
    const a = item('a')
    const writeCode = vi
      .fn<WriteCode>()
      .mockResolvedValueOnce('conflict')
      .mockResolvedValueOnce('conflict')
      .mockResolvedValueOnce('written')
    const sleep = vi.fn(noSleep)
    expect(await writeAll([a], writeCode, sleep)).toEqual([a])
    expect(writeCode).toHaveBeenCalledTimes(3)
    expect(sleep.mock.calls).toEqual([[100], [200]])
  })

  it('throws UnprocessedItemsError after 5 conflicting attempts', async () => {
    const writeCode = vi.fn<WriteCode>(() => Promise.resolve('conflict' as WriteOutcome))
    const sleep = vi.fn(noSleep)
    const err = await writeAll([item('a')], writeCode, sleep).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(UnprocessedItemsError)
    expect((err as Error).name).toBe('UnprocessedItemsError')
    expect((err as Error).message).toBe('Write conflicts remain for a')
    expect(writeCode).toHaveBeenCalledTimes(5)
    expect(sleep.mock.calls).toEqual([[100], [200], [400], [800]])
  })
})

describe('dynamoWriteCode', () => {
  function withClicks(code: string, clicks: number): DayTotals {
    return { ...item(code), clicks }
  }

  function sendAfterGet(stored: DayTotals | undefined, transact: () => Promise<unknown>) {
    return vi
      .fn<Send>()
      .mockResolvedValueOnce(stored ? { Item: stored } : {})
      .mockImplementationOnce(transact)
  }

  it.each([
    {
      name: 'a first write',
      stored: undefined,
      clicks: 5,
      delta: 5,
      put: { ConditionExpression: 'attribute_not_exists(pk)' },
    },
    {
      name: 'a grown day',
      stored: withClicks('abc', 5),
      clicks: 8,
      delta: 3,
      put: { ConditionExpression: 'clicks = :prev', ExpressionAttributeValues: { ':prev': 5 } },
    },
    {
      name: 'an unchanged rerun',
      stored: withClicks('abc', 5),
      clicks: 5,
      delta: 0,
      put: { ConditionExpression: 'clicks = :prev', ExpressionAttributeValues: { ':prev': 5 } },
    },
  ])('adds the day delta to the link for $name', async ({ stored, clicks, delta, put }) => {
    const send = sendAfterGet(stored, () => Promise.resolve({}))
    const next = withClicks('abc', clicks)
    expect(await dynamoWriteCode('stats', 'data', send)(next)).toBe('written')
    expect(send).toHaveBeenCalledTimes(2)
    const get = send.mock.calls[0]![0]
    expect(get).toBeInstanceOf(GetCommand)
    expect(get.input).toEqual({
      TableName: 'stats',
      Key: { pk: 'LINK#abc', sk: 'DAY#2026-12-01' },
      ConsistentRead: true,
    })
    const command = send.mock.calls[1]![0]
    expect(command).toBeInstanceOf(TransactWriteCommand)
    expect(command.input).toEqual({
      TransactItems: [
        {
          Update: {
            TableName: 'data',
            Key: { pk: 'LINK#abc', sk: 'LINK' },
            UpdateExpression: 'ADD clicks :delta',
            ConditionExpression: LIVE_LINK_CONDITION,
            ExpressionAttributeNames: { '#s': 'status' },
            ExpressionAttributeValues: { ':removed': 'removed', ':delta': delta },
          },
        },
        { Put: { TableName: 'stats', Item: next, ...put } },
      ],
    })
  })

  it('rejects when the previous day read fails', async () => {
    const error = new Error('get failed')
    const send = vi.fn<Send>(() => Promise.reject(error))
    await expect(dynamoWriteCode('stats', 'data', send)(item('abc'))).rejects.toBe(error)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('pins the live-link condition', () => {
    expect(LIVE_LINK_CONDITION).toBe(
      'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(deletedAt) AND attribute_not_exists(purging)',
    )
  })

  it.each([
    [['ConditionalCheckFailed', 'None'], 'skipped'],
    [['None', 'ConditionalCheckFailed'], 'conflict'],
    [['None', 'TransactionConflict'], 'conflict'],
  ])('maps cancellation reasons %j to %s', async (codes, outcome) => {
    const send = sendAfterGet(undefined, () => Promise.reject(canceled(codes)))
    expect(await dynamoWriteCode('stats', 'data', send)(item('abc'))).toBe(outcome)
  })

  it.each([canceled(['None', 'ValidationError']), new Error('boom')])(
    'rejects on %s',
    async (error) => {
      const send = sendAfterGet(undefined, () => Promise.reject(error))
      await expect(dynamoWriteCode('stats', 'data', send)(item('abc'))).rejects.toBe(error)
    },
  )
})

describe('dynamoStampClicked', () => {
  it('moves lastClickedOn forward on a live link', async () => {
    const send = vi.fn<Send>(() => Promise.resolve({}))
    await dynamoStampClicked('data', send)('abc', '2026-12-01')
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(UpdateCommand)
    expect(command.input).toEqual({
      TableName: 'data',
      Key: { pk: 'LINK#abc', sk: 'LINK' },
      UpdateExpression: 'SET lastClickedOn = :day',
      ConditionExpression: `${LIVE_LINK_CONDITION} AND (attribute_not_exists(lastClickedOn) OR lastClickedOn < :day)`,
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':removed': 'removed', ':day': '2026-12-01' },
    })
  })

  it('ignores a failed condition', async () => {
    const error = new ConditionalCheckFailedException({ message: 'no', $metadata: {} })
    const send = vi.fn<Send>(() => Promise.reject(error))
    await expect(dynamoStampClicked('data', send)('abc', '2026-12-01')).resolves.toBeUndefined()
  })

  it('rejects other errors', async () => {
    const error = new Error('boom')
    const send = vi.fn<Send>(() => Promise.reject(error))
    await expect(dynamoStampClicked('data', send)('abc', '2026-12-01')).rejects.toBe(error)
  })
})
