import { GetQueryResultsCommand, AthenaClient } from '@aws-sdk/client-athena'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { BatchWriteCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import type { DayTotals } from '../../src/shared/day-totals.js'
import { isCalendarDate } from './day-window.js'
import { foldDay, parseCountRow, type CountRow } from './fold.js'

export interface ResultPage {
  rows: (string | undefined)[][]
  nextToken?: string
}
export type GetPage = (queryExecutionId: string, nextToken?: string) => Promise<ResultPage>
export type WriteBatch = (items: DayTotals[]) => Promise<DayTotals[]>

export const RESULT_HEADER: readonly string[] = ['code', 'dim', 'key', 'n']
export const BATCH_SIZE = 25
export const MAX_WRITE_ATTEMPTS = 5

export interface UnprocessedPut {
  PutRequest?: { Item?: Record<string, unknown> | undefined }
}

export function matchUnprocessed(
  items: DayTotals[],
  unprocessed: readonly UnprocessedPut[],
): DayTotals[] {
  const byKey = new Map(items.map((item) => [`${item.pk}|${item.sk}`, item]))
  return unprocessed.map((request) => {
    const pk: unknown = request.PutRequest?.Item?.pk
    const sk: unknown = request.PutRequest?.Item?.sk
    const original =
      typeof pk === 'string' && typeof sk === 'string' ? byKey.get(`${pk}|${sk}`) : undefined
    if (!original) throw new Error('Unknown unprocessed item')
    return original
  })
}

export class UnprocessedItemsError extends Error {
  override readonly name = 'UnprocessedItemsError'
}

export interface WriteResult {
  date: string
  codes: number
}

export interface WriteDeps {
  getPage: GetPage
  writeBatch: WriteBatch
  now: () => number
  sleep: (ms: number) => Promise<void>
}

export async function readRows(getPage: GetPage, queryExecutionId: string): Promise<CountRow[]> {
  const rows: CountRow[] = []
  let nextToken: string | undefined
  let first = true
  do {
    const page = await getPage(queryExecutionId, nextToken)
    for (const cells of page.rows) {
      if (first) {
        first = false
        if (cells.length !== RESULT_HEADER.length || cells.some((c, i) => c !== RESULT_HEADER[i])) {
          throw new Error('Unexpected result header')
        }
        continue
      }
      rows.push(parseCountRow(cells))
    }
    nextToken = page.nextToken
  } while (nextToken)
  return rows
}

export async function writeAll(
  items: DayTotals[],
  writeBatch: WriteBatch,
  sleep: WriteDeps['sleep'],
): Promise<void> {
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    let pending = items.slice(i, i + BATCH_SIZE)
    for (let attempt = 1; ; attempt++) {
      pending = await writeBatch(pending)
      if (pending.length === 0) break
      if (attempt >= MAX_WRITE_ATTEMPTS) throw new UnprocessedItemsError('Unprocessed items remain')
      await sleep(100 * 2 ** (attempt - 1))
    }
  }
}

function parseInput(input: unknown): { date: string; queryExecutionId: string } {
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
    const { date, queryExecutionId } = input as Record<string, unknown>
    if (
      typeof date === 'string' &&
      isCalendarDate(date) &&
      typeof queryExecutionId === 'string' &&
      /^[A-Za-z0-9-]{1,128}$/.test(queryExecutionId)
    ) {
      return { date, queryExecutionId }
    }
  }
  throw new Error('Invalid write input')
}

export function createWriteTotals(deps: WriteDeps): (input: unknown) => Promise<WriteResult> {
  return async (input) => {
    const { date, queryExecutionId } = parseInput(input)
    const rows = await readRows(deps.getPage, queryExecutionId)
    const items = foldDay(rows, date, new Date(deps.now()).toISOString())
    await writeAll(items, deps.writeBatch, deps.sleep)
    return { date, codes: items.length }
  }
}

function athenaGetPage(): GetPage {
  const client = new AthenaClient({})
  return async (queryExecutionId, nextToken) => {
    const out = await client.send(
      new GetQueryResultsCommand({
        QueryExecutionId: queryExecutionId,
        NextToken: nextToken,
        MaxResults: 1000,
      }),
    )
    return {
      rows: (out.ResultSet?.Rows ?? []).map((row) =>
        (row.Data ?? []).map((cell) => cell.VarCharValue),
      ),
      nextToken: out.NextToken,
    }
  }
}

function dynamoWriteBatch(tableName: string): WriteBatch {
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}))
  return async (items) => {
    const out = await doc.send(
      new BatchWriteCommand({
        RequestItems: { [tableName]: items.map((Item) => ({ PutRequest: { Item } })) },
      }),
    )
    return matchUnprocessed(items, out.UnprocessedItems?.[tableName] ?? [])
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

let liveHandler: ((input: unknown) => Promise<WriteResult>) | undefined

export const handler = (event: unknown): Promise<WriteResult> => {
  liveHandler ??= createWriteTotals({
    getPage: athenaGetPage(),
    writeBatch: dynamoWriteBatch(requireEnv('TABLE_NAME')),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  })
  return liveHandler(event)
}
