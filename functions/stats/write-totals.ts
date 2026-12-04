import { GetQueryResultsCommand, AthenaClient } from '@aws-sdk/client-athena'
import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { DayTotals } from '../../src/shared/day-totals.js'
import { linkKey } from '../../src/shared/table-keys.js'
import { isCalendarDate } from '../../src/shared/time.js'
import { foldDay, parseCountRow, type CountRow } from './fold.js'

export interface ResultPage {
  rows: (string | undefined)[][]
  nextToken?: string
}
export type GetPage = (queryExecutionId: string, nextToken?: string) => Promise<ResultPage>
export type WriteOutcome = 'written' | 'skipped' | 'conflict'
export type WriteCode = (item: DayTotals) => Promise<WriteOutcome>
export type StampClicked = (code: string, date: string) => Promise<void>
export type Send = (command: GetCommand | TransactWriteCommand | UpdateCommand) => Promise<unknown>

const RESULT_HEADER: readonly string[] = ['code', 'dim', 'key', 'n']
export const MAX_WRITE_ATTEMPTS = 5
export const LIVE_LINK_CONDITION =
  'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(deletedAt) AND attribute_not_exists(purging)'
const LIVE_LINK_NAMES = { '#s': 'status' }
const LIVE_LINK_VALUES = { ':removed': 'removed' }

export class UnprocessedItemsError extends Error {
  override readonly name = 'UnprocessedItemsError'
}

export interface WriteResult {
  date: string
  codes: number
  written: number
  skipped: number
}

export interface WriteDeps {
  getPage: GetPage
  writeCode: WriteCode
  stampClicked: StampClicked
  now: () => number
  sleep: (ms: number) => Promise<void>
}

function codeOf(item: DayTotals): string {
  return item.pk.slice('LINK#'.length)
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
  writeCode: WriteCode,
  sleep: WriteDeps['sleep'],
): Promise<DayTotals[]> {
  const written: DayTotals[] = []
  for (const item of items) {
    for (let attempt = 1; ; attempt++) {
      const outcome = await writeCode(item)
      if (outcome === 'written') written.push(item)
      if (outcome !== 'conflict') break
      if (attempt >= MAX_WRITE_ATTEMPTS) {
        throw new UnprocessedItemsError(`Write conflicts remain for ${codeOf(item)}`)
      }
      await sleep(100 * 2 ** (attempt - 1))
    }
  }
  return written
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
    const written = await writeAll(items, deps.writeCode, deps.sleep)
    for (const item of written) {
      if (item.clicks > 0) await deps.stampClicked(codeOf(item), date)
    }
    return {
      date,
      codes: items.length,
      written: written.length,
      skipped: items.length - written.length,
    }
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

async function readPreviousClicks(
  statsTable: string,
  item: DayTotals,
  send: Send,
): Promise<number | undefined> {
  const out = (await send(
    new GetCommand({
      TableName: statsTable,
      Key: { pk: item.pk, sk: item.sk },
      ConsistentRead: true,
    }),
  )) as { Item?: Record<string, unknown> } | undefined
  const clicks = out?.Item?.clicks
  return typeof clicks === 'number' ? clicks : undefined
}

export function dynamoWriteCode(statsTable: string, linkTable: string, send: Send): WriteCode {
  return async (item) => {
    const prev = await readPreviousClicks(statsTable, item, send)
    const put =
      prev === undefined
        ? { ConditionExpression: 'attribute_not_exists(pk)' }
        : { ConditionExpression: 'clicks = :prev', ExpressionAttributeValues: { ':prev': prev } }
    try {
      await send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: linkTable,
                Key: linkKey(codeOf(item)),
                UpdateExpression: 'ADD clicks :delta',
                ConditionExpression: LIVE_LINK_CONDITION,
                ExpressionAttributeNames: LIVE_LINK_NAMES,
                ExpressionAttributeValues: {
                  ...LIVE_LINK_VALUES,
                  ':delta': item.clicks - (prev ?? 0),
                },
              },
            },
            { Put: { TableName: statsTable, Item: item, ...put } },
          ],
        }),
      )
      return 'written'
    } catch (error) {
      if (error instanceof TransactionCanceledException) {
        const reasons = error.CancellationReasons ?? []
        if (reasons[0]?.Code === 'ConditionalCheckFailed') return 'skipped'
        if (reasons[1]?.Code === 'ConditionalCheckFailed') return 'conflict'
        if (reasons.some((reason) => reason.Code === 'TransactionConflict')) return 'conflict'
      }
      throw error
    }
  }
}

export function dynamoStampClicked(linkTable: string, send: Send): StampClicked {
  return async (code, date) => {
    try {
      await send(
        new UpdateCommand({
          TableName: linkTable,
          Key: linkKey(code),
          UpdateExpression: 'SET lastClickedOn = :day',
          ConditionExpression: `${LIVE_LINK_CONDITION} AND (attribute_not_exists(lastClickedOn) OR lastClickedOn < :day)`,
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: { ':removed': 'removed', ':day': date },
        }),
      )
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return
      throw error
    }
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

let liveHandler: ((input: unknown) => Promise<WriteResult>) | undefined

export const handler = (event: unknown): Promise<WriteResult> => {
  if (!liveHandler) {
    const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}))
    const send: Send = (command) => doc.send(command as TransactWriteCommand)
    const linkTable = requireEnv('LINK_TABLE_NAME')
    liveHandler = createWriteTotals({
      getPage: athenaGetPage(),
      writeCode: dynamoWriteCode(requireEnv('TABLE_NAME'), linkTable, send),
      stampClicked: dynamoStampClicked(linkTable, send),
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    })
  }
  return liveHandler(event)
}
