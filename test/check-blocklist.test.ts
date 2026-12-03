import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import {
  cachedMatcher,
  dynamoBlocklistStore,
  entryMatches,
  firstMatch,
  type BlocklistEntry,
} from '../src/check/blocklist.js'
import { urlKey, type UrlKey } from '../src/check/url-key.js'
import type { DocSend } from '../functions/app/dynamo.js'
import { readFileSync } from 'node:fs'

const NOW = '2026-12-03T10:00:00.000Z'
const KEY = { pk: 'BLOCKLIST', sk: 'ENTRY#abc' }
const conflict = () => new ConditionalCheckFailedException({ message: 'failed', $metadata: {} })

function setup() {
  const send = vi.fn<DocSend>()
  const store = dynamoBlocklistStore('T', send, () => 'abcdefghijkl')
  return { send, store }
}

function input(send: ReturnType<typeof vi.fn<DocSend>>, call = 0) {
  return (send.mock.calls[call]![0] as { input: unknown }).input
}

describe('draft', () => {
  const base = {
    kind: 'domain' as const,
    value: 'evil.com',
    type: 'phishing' as const,
    reason: 'r',
    addedBy: 'u',
    now: NOW,
  }

  it('puts the exact item and returns the entry without keys', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    const entry = await store.draft({ ...base, privateSuffix: false })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toBeInstanceOf(PutCommand)
    const expected = {
      entryId: 'abcdefghijkl',
      kind: 'domain',
      value: 'evil.com',
      type: 'phishing',
      reason: 'r',
      addedBy: 'u',
      createdAt: NOW,
      state: 'preview',
    }
    expect(input(send)).toEqual({
      TableName: 'T',
      Item: { pk: 'BLOCKLIST', sk: 'ENTRY#abcdefghijkl', ...expected },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(entry).toEqual(expected)
  })

  it('sets privateSuffix only when asked', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    const entry = await store.draft({ ...base, privateSuffix: true })
    expect(entry.privateSuffix).toBe(true)
    expect((input(send) as { Item: { privateSuffix?: true } }).Item.privateSuffix).toBe(true)
  })
})

describe('list', () => {
  it('pages and sorts newest first', async () => {
    const { send, store } = setup()
    send
      .mockResolvedValueOnce({
        Items: [{ pk: 'BLOCKLIST', sk: 'ENTRY#a', entryId: 'a', createdAt: '2026-01-01' }],
        LastEvaluatedKey: { pk: 'BLOCKLIST', sk: 'ENTRY#a' },
      })
      .mockResolvedValueOnce({
        Items: [{ pk: 'BLOCKLIST', sk: 'ENTRY#b', entryId: 'b', createdAt: '2026-02-01' }],
      })
    const entries = await store.list()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[0]![0]).toBeInstanceOf(QueryCommand)
    expect(input(send, 0)).toEqual({
      TableName: 'T',
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': 'BLOCKLIST' },
    })
    expect(input(send, 1)).toEqual({
      TableName: 'T',
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': 'BLOCKLIST' },
      ExclusiveStartKey: { pk: 'BLOCKLIST', sk: 'ENTRY#a' },
    })
    expect(entries.map((e) => e.entryId)).toEqual(['b', 'a'])
    expect(entries[0]).not.toHaveProperty('pk')
  })
})

describe('activate', () => {
  it('sends the exact input', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    expect(await store.activate('abc', NOW)).toBe('ok')
    expect(send.mock.calls[0]![0]).toBeInstanceOf(UpdateCommand)
    expect(input(send)).toEqual({
      TableName: 'T',
      Key: KEY,
      UpdateExpression: 'SET #state = :active, confirmedAt = :now',
      ConditionExpression: 'attribute_exists(pk) AND #state = :preview',
      ExpressionAttributeNames: { '#state': 'state' },
      ExpressionAttributeValues: { ':active': 'active', ':preview': 'preview', ':now': NOW },
    })
  })

  it('maps conflicts to not_found or not_preview', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({})
    expect(await store.activate('abc', NOW)).toBe('not_found')
    expect(send.mock.calls[1]![0]).toBeInstanceOf(GetCommand)
    expect(input(send, 1)).toEqual({ TableName: 'T', Key: KEY, ConsistentRead: true })

    send.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({ Item: { state: 'active' } })
    expect(await store.activate('abc', NOW)).toBe('not_preview')

    send.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({ Item: { state: 'removed' } })
    expect(await store.activate('abc', NOW)).toBe('not_found')
  })

  it('propagates other errors', async () => {
    const { send, store } = setup()
    send.mockRejectedValue(new Error('boom'))
    await expect(store.activate('abc', NOW)).rejects.toThrow('boom')
  })
})

describe('remove, sweep and counts', () => {
  it('remove keeps the item and conflicts return false', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    expect(await store.remove('abc', NOW)).toBe(true)
    expect(input(send)).toEqual({
      TableName: 'T',
      Key: KEY,
      UpdateExpression: 'SET #state = :removed, removedAt = :now',
      ConditionExpression: 'attribute_exists(pk) AND #state <> :removed',
      ExpressionAttributeNames: { '#state': 'state' },
      ExpressionAttributeValues: { ':removed': 'removed', ':now': NOW },
    })
    send.mockRejectedValueOnce(conflict())
    expect(await store.remove('abc', NOW)).toBe(false)
    expect(readFileSync('src/check/blocklist.ts', 'utf8')).not.toContain('DeleteCommand')
  })

  it('saveSweep with and without a cursor', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    expect(await store.saveSweep('abc', { cursor: 'c1', disabledCount: 3 })).toBe(true)
    expect(input(send, 0)).toEqual({
      TableName: 'T',
      Key: KEY,
      UpdateExpression: 'SET sweepCursor = :cursor, disabledCount = :n',
      ConditionExpression: 'attribute_exists(pk) AND #state = :active',
      ExpressionAttributeNames: { '#state': 'state' },
      ExpressionAttributeValues: { ':active': 'active', ':cursor': 'c1', ':n': 3 },
    })
    await store.saveSweep('abc', { disabledCount: 4 })
    expect(input(send, 1)).toEqual({
      TableName: 'T',
      Key: KEY,
      UpdateExpression: 'SET disabledCount = :n REMOVE sweepCursor',
      ConditionExpression: 'attribute_exists(pk) AND #state = :active',
      ExpressionAttributeNames: { '#state': 'state' },
      ExpressionAttributeValues: { ':active': 'active', ':n': 4 },
    })
    send.mockRejectedValueOnce(conflict())
    expect(await store.saveSweep('abc', { disabledCount: 5 })).toBe(false)
  })

  it('setPreviewCount and finishSweep send exact inputs and swallow conflicts', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(conflict()).mockRejectedValueOnce(conflict())
    await expect(store.setPreviewCount('abc', 7)).resolves.toBeUndefined()
    await expect(store.finishSweep('abc', NOW, 9)).resolves.toBeUndefined()
    expect(input(send, 0)).toEqual({
      TableName: 'T',
      Key: KEY,
      UpdateExpression: 'SET previewCount = :n',
      ConditionExpression: 'attribute_exists(pk)',
      ExpressionAttributeValues: { ':n': 7 },
    })
    expect(input(send, 1)).toEqual({
      TableName: 'T',
      Key: KEY,
      UpdateExpression: 'SET sweptAt = :at, disabledCount = :n REMOVE sweepCursor',
      ConditionExpression: 'attribute_exists(pk)',
      ExpressionAttributeValues: { ':at': NOW, ':n': 9 },
    })
  })
})

function entry(over: Partial<BlocklistEntry>): BlocklistEntry {
  return {
    entryId: 'e',
    kind: 'domain',
    value: 'evil.com',
    type: 'spam',
    reason: 'r',
    addedBy: 'u',
    createdAt: NOW,
    state: 'active',
    ...over,
  }
}

const keysOf = (url: string): UrlKey[] => [urlKey(url)!]

describe('matching', () => {
  it('matches domains and addresses', () => {
    expect(entryMatches(entry({}), keysOf('https://a.evil.com/x'))).toBe(true)
    const address = entry({ kind: 'address', value: 'evil.com/abc' })
    expect(entryMatches(address, keysOf('https://www.evil.com/abc/1'))).toBe(true)
    expect(entryMatches(address, keysOf('https://www.evil.com/abcd'))).toBe(false)
  })

  it('firstMatch only considers active entries', () => {
    const keys = keysOf('https://a.evil.com/x')
    expect(
      firstMatch([entry({ state: 'preview' }), entry({ state: 'removed' })], keys),
    ).toBeUndefined()
    const active = entry({ entryId: 'act' })
    expect(firstMatch([entry({ state: 'preview' }), active], keys)).toBe(active)
  })
})

describe('cachedMatcher', () => {
  const keys = keysOf('https://evil.com/')

  it('caches for the configured seconds', async () => {
    const load = vi.fn().mockResolvedValue([entry({})])
    let t = 0
    const matcher = cachedMatcher(load, 60, () => t)
    expect((await matcher.match(keys))?.entryId).toBe('e')
    t = 59_999
    await matcher.match(keys)
    expect(load).toHaveBeenCalledTimes(1)
    t = 60_000
    await matcher.match(keys)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('reloads every call with 0 seconds', async () => {
    const load = vi.fn().mockResolvedValue([])
    const matcher = cachedMatcher(load, 0, () => 0)
    await matcher.match(keys)
    await matcher.match(keys)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('keeps no cache after a load error', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue([])
    const matcher = cachedMatcher(load, 60, () => 0)
    await expect(matcher.match(keys)).rejects.toThrow('boom')
    await expect(matcher.match(keys)).resolves.toBeUndefined()
    expect(load).toHaveBeenCalledTimes(2)
  })
})
