import { QueryCommand, type QueryCommandInput } from '@aws-sdk/lib-dynamodb'
import { z } from 'zod'
import type { DocSend } from './dynamo.js'
import { SEARCH_MAX_CHARS, SEARCH_MIN_CHARS } from '../../src/shared/search.js'

const LIST_BATCH = 25
const LIST_CALL_LIMIT = 100
const LIST_MAX_CALLS = 5

export const qParam: z.ZodType<string> = z
  .string()
  .trim()
  .toLowerCase()
  .min(SEARCH_MIN_CHARS)
  .max(SEARCH_MAX_CHARS)

export interface Filter {
  expression: string
  names?: Record<string, string>
  values?: Record<string, unknown>
}

export function andFilters(...filters: (Filter | undefined)[]): Filter | undefined {
  const present = filters.filter((filter): filter is Filter => filter !== undefined)
  if (present.length === 0) return undefined
  return {
    expression: present.map((filter) => `(${filter.expression})`).join(' AND '),
    names: Object.assign({}, ...present.map((filter) => filter.names)) as Record<string, string>,
    values: Object.assign({}, ...present.map((filter) => filter.values)) as Record<string, unknown>,
  }
}

export function searchFilter(q: string | undefined, withName = false): Filter | undefined {
  if (q === undefined) return undefined
  return {
    expression: withName
      ? '(contains(#search, :q) OR contains(nameSearch, :q))'
      : 'contains(#search, :q)',
    names: { '#search': 'search' },
    values: { ':q': q },
  }
}

export type BaseQuery = Omit<
  QueryCommandInput,
  'FilterExpression' | 'Limit' | 'ExclusiveStartKey' | 'Select'
>

// DynamoDB rejects an empty ExpressionAttributeNames or ExpressionAttributeValues map.
function nonEmpty<T>(key: string, map: Record<string, T>): Record<string, Record<string, T>> {
  return Object.keys(map).length > 0 ? { [key]: map } : {}
}

function withFilter(input: BaseQuery, filter: Filter | undefined): QueryCommandInput {
  if (!filter) return { ...input }
  const { ExpressionAttributeNames, ExpressionAttributeValues, ...rest } = input
  return {
    ...rest,
    FilterExpression: filter.expression,
    ...nonEmpty('ExpressionAttributeNames', { ...ExpressionAttributeNames, ...filter.names }),
    ...nonEmpty('ExpressionAttributeValues', { ...ExpressionAttributeValues, ...filter.values }),
  }
}

function keyOf(item: Record<string, unknown>, keyNames: readonly string[]): Record<string, string> {
  return Object.fromEntries(keyNames.map((name) => [name, String(item[name])]))
}

export async function queryBatch(
  send: DocSend,
  input: BaseQuery,
  filter: Filter | undefined,
  keyNames: readonly string[],
  startKey?: Record<string, unknown>,
  callLimit = LIST_CALL_LIMIT,
): Promise<{ items: Record<string, unknown>[]; nextKey?: Record<string, string> }> {
  const base = withFilter(input, filter)
  const items: Record<string, unknown>[] = []
  let cursor = startKey
  for (let calls = 0; calls < LIST_MAX_CALLS; calls += 1) {
    const out = await send(
      new QueryCommand({
        ...base,
        Limit: filter ? callLimit : LIST_BATCH - items.length,
        ...(cursor ? { ExclusiveStartKey: cursor } : {}),
      }),
    )
    const page = out.Items ?? []
    const room = LIST_BATCH - items.length
    if (page.length > room) {
      const kept = page.slice(0, room)
      items.push(...kept)
      return { items, nextKey: keyOf(kept[kept.length - 1] ?? {}, keyNames) }
    }
    items.push(...page)
    const last = out.LastEvaluatedKey as Record<string, string> | undefined
    if (!last) return { items }
    if (items.length === LIST_BATCH) return { items, nextKey: last }
    cursor = last
  }
  return { items, nextKey: cursor as Record<string, string> | undefined }
}

export async function countQuery(
  send: DocSend,
  input: BaseQuery,
  filter?: Filter,
): Promise<number> {
  const base = withFilter(input, filter)
  let total = 0
  let cursor: Record<string, unknown> | undefined
  do {
    const out = await send(
      new QueryCommand({
        ...base,
        Select: 'COUNT',
        ...(cursor ? { ExclusiveStartKey: cursor } : {}),
      }),
    )
    total += out.Count ?? 0
    cursor = out.LastEvaluatedKey
  } while (cursor)
  return total
}
