import { describe, expect, it, vi } from 'vitest'
import type { DocOutput, DocSend } from '../functions/app/dynamo.js'
import {
  andFilters,
  countQuery,
  qParam,
  queryBatch,
  searchFilter,
} from '../functions/app/list-query.js'

const base = {
  TableName: 't',
  KeyConditionExpression: 'pk = :pk',
  ExpressionAttributeValues: { ':pk': 'P' },
}
const keyNames = ['pk', 'sk'] as const
const rows = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({ pk: 'P', sk: `S${String(from + i)}`, n: from + i }))

function fakeSend(pages: DocOutput[]) {
  const send = vi.fn<DocSend>()
  for (const page of pages) send.mockResolvedValueOnce(page)
  return send
}
const inputOf = (send: ReturnType<typeof fakeSend>, call: number) =>
  (send.mock.calls[call]?.[0] as unknown as { input: Record<string, unknown> }).input

describe('qParam', () => {
  it('trims and lowercases', () => {
    expect(qParam.parse('  Sara ')).toBe('sara')
  })

  it('rejects too short and too long', () => {
    expect(qParam.safeParse('a').success).toBe(false)
    expect(qParam.safeParse('a'.repeat(101)).success).toBe(false)
  })
})

describe('andFilters', () => {
  it('joins in parentheses and merges names and values', () => {
    expect(
      andFilters({ expression: 'a', names: { '#a': 'a' }, values: { ':a': 1 } }, undefined, {
        expression: 'b',
        names: { '#b': 'b' },
        values: { ':b': 2 },
      }),
    ).toEqual({
      expression: '(a) AND (b)',
      names: { '#a': 'a', '#b': 'b' },
      values: { ':a': 1, ':b': 2 },
    })
  })

  it('returns undefined when every filter is undefined', () => {
    expect(andFilters(undefined, undefined)).toBeUndefined()
  })
})

describe('searchFilter', () => {
  it('names the reserved search attribute', () => {
    expect(searchFilter('x')).toEqual({
      expression: 'contains(#search, :q)',
      names: { '#search': 'search' },
      values: { ':q': 'x' },
    })
  })

  it('adds the name search with OR', () => {
    expect(searchFilter('x', true)?.expression).toBe(
      '(contains(#search, :q) OR contains(nameSearch, :q))',
    )
  })

  it('returns undefined without q', () => {
    expect(searchFilter(undefined)).toBeUndefined()
  })
})

describe('queryBatch', () => {
  it('cuts a 30-match call at 25 and keys the cursor on the last kept item', async () => {
    const send = fakeSend([{ Items: rows(0, 30), LastEvaluatedKey: { pk: 'P', sk: 'S99' } }])
    const result = await queryBatch(send, base, searchFilter('x'), keyNames)
    expect(result.items).toHaveLength(25)
    expect(result.nextKey).toEqual({ pk: 'P', sk: 'S24' })
    expect(send).toHaveBeenCalledTimes(1)
    const input = inputOf(send, 0)
    expect(input).toMatchObject({
      Limit: 100,
      FilterExpression: 'contains(#search, :q)',
      ExpressionAttributeNames: { '#search': 'search' },
      ExpressionAttributeValues: { ':pk': 'P', ':q': 'x' },
    })
    expect(input).not.toHaveProperty('ExclusiveStartKey')
  })

  it('stops after five calls and returns the last evaluated key', async () => {
    const pages = Array.from({ length: 6 }, (_, call) => ({
      Items: rows(call * 3, 3),
      LastEvaluatedKey: { pk: 'P', sk: `K${String(call)}` },
    }))
    const send = fakeSend(pages)
    const result = await queryBatch(send, base, undefined, keyNames)
    expect(result.items).toHaveLength(15)
    expect(result.nextKey).toEqual({ pk: 'P', sk: 'K4' })
    expect(send).toHaveBeenCalledTimes(5)
    expect(inputOf(send, 1).ExclusiveStartKey).toEqual({ pk: 'P', sk: 'K0' })
    expect(inputOf(send, 4).ExclusiveStartKey).toEqual({ pk: 'P', sk: 'K3' })
    for (let call = 0; call < 5; call += 1) {
      expect(inputOf(send, call).Limit).toBe(25 - call * 3)
      expect(inputOf(send, call)).not.toHaveProperty('FilterExpression')
    }
  })

  it('reads only what the batch still needs when there is no filter', async () => {
    const send = fakeSend([
      { Items: rows(0, 10), LastEvaluatedKey: { pk: 'P', sk: 'S9' } },
      { Items: rows(10, 15), LastEvaluatedKey: { pk: 'P', sk: 'S24' } },
    ])
    const result = await queryBatch(send, base, undefined, keyNames)
    expect(result.items).toHaveLength(25)
    expect(result.nextKey).toEqual({ pk: 'P', sk: 'S24' })
    expect(inputOf(send, 0).Limit).toBe(25)
    expect(inputOf(send, 1).Limit).toBe(15)
  })

  it('ends without a cursor when a call has no last evaluated key', async () => {
    const send = fakeSend([
      { Items: rows(0, 4), LastEvaluatedKey: { pk: 'P', sk: 'K0' } },
      { Items: rows(4, 2) },
    ])
    const result = await queryBatch(send, base, undefined, keyNames)
    expect(result.items).toHaveLength(6)
    expect(result.nextKey).toBeUndefined()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('uses the last evaluated key when the batch fills on the call last item', async () => {
    const send = fakeSend([
      { Items: rows(0, 20), LastEvaluatedKey: { pk: 'P', sk: 'K0' } },
      { Items: rows(20, 5), LastEvaluatedKey: { pk: 'P', sk: 'K1' } },
    ])
    const result = await queryBatch(send, base, undefined, keyNames)
    expect(result.items).toHaveLength(25)
    expect(result.nextKey).toEqual({ pk: 'P', sk: 'K1' })
  })

  it('passes the start key on the first call', async () => {
    const send = fakeSend([{ Items: [] }])
    await queryBatch(send, base, undefined, keyNames, { pk: 'P', sk: 'START' })
    expect(inputOf(send, 0).ExclusiveStartKey).toEqual({ pk: 'P', sk: 'START' })
  })
})

describe('countQuery', () => {
  it('sums counts across pages with Select COUNT', async () => {
    const send = fakeSend([{ Count: 7, LastEvaluatedKey: { pk: 'P', sk: 'K0' } }, { Count: 5 }])
    expect(await countQuery(send, base, searchFilter('x', true))).toBe(12)
    expect(send).toHaveBeenCalledTimes(2)
    expect(inputOf(send, 0)).toMatchObject({
      Select: 'COUNT',
      ExpressionAttributeValues: { ':q': 'x' },
    })
    expect(inputOf(send, 0)).not.toHaveProperty('ExclusiveStartKey')
    expect(inputOf(send, 1).ExclusiveStartKey).toEqual({ pk: 'P', sk: 'K0' })
  })
})

describe('empty expression maps', () => {
  it('never sends an empty ExpressionAttributeNames map', async () => {
    const inputs: Record<string, unknown>[] = []
    const send = ((command: { input: Record<string, unknown> }) => {
      inputs.push(command.input)
      return Promise.resolve({ Items: [] })
    }) as unknown as Parameters<typeof queryBatch>[0]
    const filter = andFilters({ expression: 'attribute_exists(safetyDisabled)' })
    await queryBatch(
      send,
      {
        TableName: 't',
        KeyConditionExpression: 'gsi1pk = :pk',
        ExpressionAttributeValues: { ':pk': 'OWNER#1' },
      },
      filter,
      ['pk', 'sk'],
    )
    expect(inputs[0]).not.toHaveProperty('ExpressionAttributeNames')
    expect(inputs[0]).toMatchObject({ ExpressionAttributeValues: { ':pk': 'OWNER#1' } })
  })
})
