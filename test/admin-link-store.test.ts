import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocSend } from '../functions/admin/dynamo.js'
import {
  decodeCursor,
  dynamoLinkStore,
  encodeCursor,
  type TableKey,
} from '../functions/admin/link-store.js'
import { linkKey } from '../src/shared/link-item.js'

const NOW = '2026-12-02T10:00:00.000Z'
const conflict = () => new ConditionalCheckFailedException({ message: 'failed', $metadata: {} })

function setup(newCode?: () => string) {
  const send = vi.fn<DocSend>()
  return { send, store: dynamoLinkStore('links', send, newCode) }
}

function item(code: string, destination = 'https://x.test/') {
  return { ...linkKey(code), code, destination, status: 'active', createdAt: NOW }
}

function enc(value: unknown): string {
  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString(
    'base64url',
  )
}

describe('create', () => {
  it('puts a custom code once', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    const result = await store.create({
      code: 'my-link',
      destination: 'https://x.test/',
      ownerId: 'sub-1',
      now: NOW,
    })
    expect(send).toHaveBeenCalledTimes(1)
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(PutCommand)
    expect(command.input).toEqual({
      TableName: 'links',
      Item: {
        pk: 'LINK#my-link',
        sk: 'LINK',
        code: 'my-link',
        destination: 'https://x.test/',
        status: 'active',
        ownerId: 'sub-1',
        createdAt: NOW,
      },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(result).toEqual({
      ok: true,
      link: {
        code: 'my-link',
        destination: 'https://x.test/',
        status: 'active',
        ownerId: 'sub-1',
        createdAt: NOW,
      },
    })
  })

  it('reports code_taken after one put', async () => {
    const { send, store } = setup()
    send.mockRejectedValue(conflict())
    const result = await store.create({
      code: 'my-link',
      destination: 'https://x.test/',
      ownerId: 's',
      now: NOW,
    })
    expect(result).toEqual({ ok: false, reason: 'code_taken' })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('skips reserved codes and retries conflicts', async () => {
    const codes = ['admin', 'aaaaaaa', 'bbbbbbb']
    const { send, store } = setup(() => codes.shift()!)
    send.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({})
    const result = await store.create({ destination: 'https://x.test/', ownerId: 's', now: NOW })
    const puts = send.mock.calls.map(
      ([c]) => (c.input as unknown as { Item: { code: string } }).Item.code,
    )
    expect(puts).toEqual(['aaaaaaa', 'bbbbbbb'])
    expect(result.ok && result.link.code).toBe('bbbbbbb')
  })

  it('gives up after five conflicts', async () => {
    const { send, store } = setup(() => 'ccccccc')
    send.mockRejectedValue(conflict())
    const result = await store.create({ destination: 'https://x.test/', ownerId: 's', now: NOW })
    expect(result).toEqual({ ok: false, reason: 'code_generation_failed' })
    expect(send).toHaveBeenCalledTimes(5)
  })

  it('propagates other errors', async () => {
    const { send, store } = setup()
    send.mockRejectedValue(new Error('boom'))
    await expect(
      store.create({ code: 'abc', destination: 'https://x.test/', ownerId: 's', now: NOW }),
    ).rejects.toThrow('boom')
  })
})

describe('get', () => {
  it('reads consistently and returns undefined when missing', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    expect(await store.get('abc')).toBeUndefined()
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(GetCommand)
    expect(command.input).toEqual({ TableName: 'links', Key: linkKey('abc'), ConsistentRead: true })
  })
})

describe('list', () => {
  it('follows LastEvaluatedKey in Scan order', async () => {
    const { send, store } = setup()
    const key = linkKey('bbb')
    send
      .mockResolvedValueOnce({ Items: [item('ccc'), item('bbb')], LastEvaluatedKey: key })
      .mockResolvedValueOnce({ Items: [item('aaa')] })
    const page = await store.list()
    expect(page.links.map((l) => l.code)).toEqual(['ccc', 'bbb', 'aaa'])
    expect(page.nextKey).toBeUndefined()
    expect(send).toHaveBeenCalledTimes(2)
    const [first, second] = send.mock.calls.map(([c]) => c)
    expect(first).toBeInstanceOf(ScanCommand)
    expect(first!.input).toEqual({
      TableName: 'links',
      FilterExpression: 'sk = :link',
      ExpressionAttributeValues: { ':link': 'LINK' },
      Limit: 100,
    })
    expect(second!.input).toMatchObject({ Limit: 98, ExclusiveStartKey: key })
  })

  it('starts after the given key', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Items: [] })
    await store.list(linkKey('abc'))
    expect(send.mock.calls[0]![0].input).toMatchObject({
      ExclusiveStartKey: { pk: 'LINK#abc', sk: 'LINK' },
    })
  })

  it('stops at 100 items with a nextKey', async () => {
    const { send, store } = setup()
    const key = linkKey('zzz')
    send.mockResolvedValue({
      Items: Array.from({ length: 100 }, (_, i) => item(`code${i}`)),
      LastEvaluatedKey: key,
    })
    const page = await store.list()
    expect(page.links).toHaveLength(100)
    expect(page.nextKey).toEqual(key)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('stops after five empty Scans', async () => {
    const { send, store } = setup()
    let n = 0
    send.mockImplementation(() =>
      Promise.resolve({
        Items: [],
        LastEvaluatedKey: linkKey(`k${(n += 1)}aa`),
      }),
    )
    const page = await store.list()
    expect(send).toHaveBeenCalledTimes(5)
    expect(page.links).toHaveLength(0)
    expect(page.nextKey).toEqual(linkKey('k5aa'))
  })

  it('returns a non-link LastEvaluatedKey as nextKey and continues from it', async () => {
    const { send, store } = setup()
    const key = { pk: 'USER#abc', sk: 'PROFILE' }
    send.mockResolvedValueOnce({
      Items: Array.from({ length: 100 }, (_, i) => item(`code${i}`)),
      LastEvaluatedKey: key,
    })
    const page = await store.list()
    expect(page.nextKey).toEqual(key)
    const cursor = decodeCursor(encodeCursor(page.nextKey!))
    send.mockResolvedValueOnce({ Items: [item('aaa')] })
    const next = await store.list(cursor)
    expect(next.links.map((l) => l.code)).toEqual(['aaa'])
    expect(send.mock.calls[1]![0].input).toMatchObject({ ExclusiveStartKey: key })
  })

  it('bounds the page by bytes', async () => {
    const { send, store } = setup()
    const big = 'x'.repeat(600_000)
    send.mockResolvedValue({ Items: [item('aaa', big), item('bbb', big), item('ccc', big)] })
    const page = await store.list()
    expect(page.links).toHaveLength(1)
    expect(page.nextKey).toEqual({ pk: 'LINK#aaa', sk: 'LINK' })
  })
})

describe('cursor', () => {
  it('round-trips', () => {
    expect(decodeCursor(encodeCursor(linkKey('abc')))).toEqual(linkKey('abc'))
    const other = { pk: 'USER#abc', sk: 'PROFILE' }
    expect(decodeCursor(encodeCursor(other))).toEqual(other)
  })

  it('accepts the longest keys', () => {
    const key = { pk: '\u0001'.repeat(200), sk: '\u0001'.repeat(100) }
    expect(decodeCursor(encodeCursor(key))).toEqual(key)
  })

  it.each([
    ['empty', ''],
    ['not base64url', '!!'],
    ['too long', 'a'.repeat(2424)],
    ['bad base64url json', 'a'],
    ['bad json', enc('{')],
    ['empty pk', enc({ pk: '', sk: 'LINK' })],
    ['empty sk', enc({ pk: 'LINK#abc', sk: '' })],
    ['over-long pk', enc({ pk: 'p'.repeat(201), sk: 'LINK' })],
    ['over-long sk', enc({ pk: 'LINK#abc', sk: 's'.repeat(101) })],
    ['non-string pk', enc({ pk: 1, sk: 'LINK' })],
    ['missing sk', enc({ pk: 'LINK#abc' })],
    ['extra key', enc({ pk: 'LINK#abc', sk: 'LINK', x: 1 })],
  ])('rejects %s', (_name, text) => {
    expect(decodeCursor(text)).toBeUndefined()
  })

  it('typechecks keys', () => {
    const key: TableKey = linkKey('abc')
    expect(encodeCursor(key)).toMatch(/^[A-Za-z0-9_-]+$/)
  })
})

describe('update', () => {
  it('disables with a reason', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Attributes: item('abc') })
    await store.update('abc', { status: 'disabled' }, NOW)
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(UpdateCommand)
    expect(command.input).toEqual({
      TableName: 'links',
      Key: linkKey('abc'),
      UpdateExpression: 'SET updatedAt = :now, #s = :status, disabledReason = :reason',
      ConditionExpression: 'attribute_exists(pk) AND #s <> :removed',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: {
        ':now': NOW,
        ':removed': 'removed',
        ':status': 'disabled',
        ':reason': 'admin',
      },
      ReturnValues: 'ALL_NEW',
    })
  })

  it('re-activates and changes the destination', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Attributes: item('abc') })
    await store.update('abc', { status: 'active', destination: 'https://x.test/' }, NOW)
    expect(send.mock.calls[0]![0].input).toMatchObject({
      UpdateExpression:
        'SET updatedAt = :now, destination = :destination, #s = :status REMOVE disabledReason',
      ExpressionAttributeValues: {
        ':now': NOW,
        ':removed': 'removed',
        ':status': 'active',
        ':destination': 'https://x.test/',
      },
    })
  })

  it('reports not_found', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({})
    expect(await store.update('abc', { status: 'active' }, NOW)).toEqual({
      ok: false,
      reason: 'not_found',
    })
  })

  it('reports link_removed', async () => {
    const { send, store } = setup()
    send
      .mockRejectedValueOnce(conflict())
      .mockResolvedValueOnce({ Item: { ...item('abc'), status: 'removed' } })
    expect(await store.update('abc', { status: 'active' }, NOW)).toEqual({
      ok: false,
      reason: 'link_removed',
    })
  })
})

describe('remove', () => {
  it('writes a tombstone', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({
      Attributes: {
        ...linkKey('abc'),
        code: 'abc',
        status: 'removed',
        createdAt: NOW,
        updatedAt: NOW,
      },
    })
    const result = await store.remove('abc', NOW)
    expect(send.mock.calls[0]![0].input).toEqual({
      TableName: 'links',
      Key: linkKey('abc'),
      UpdateExpression:
        'SET #s = :removed, updatedAt = :now REMOVE destination, ownerId, disabledReason',
      ConditionExpression: 'attribute_exists(pk)',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':removed': 'removed', ':now': NOW },
      ReturnValues: 'ALL_NEW',
    })
    expect(result.ok && result.link).toEqual({
      code: 'abc',
      status: 'removed',
      createdAt: NOW,
      updatedAt: NOW,
    })
  })

  it('reports not_found', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({})
    expect(await store.remove('abc', NOW)).toEqual({ ok: false, reason: 'not_found' })
  })
})
