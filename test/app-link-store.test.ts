import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import {
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocSend } from '../functions/app/dynamo.js'
import {
  decodeCursor,
  dynamoLinkStore,
  encodeCursor,
  linkIndexFields,
  type TableKey,
} from '../functions/app/link-store.js'
import { linkKey } from '../src/shared/link-item.js'
import type { SafetyHold } from '../src/shared/link-state.js'

const NOW = '2026-12-02T10:00:00.000Z'
const conflict = () => new ConditionalCheckFailedException({ message: 'failed', $metadata: {} })

function setup(newCode?: () => string) {
  const send = vi.fn<DocSend>()
  return { send, store: dynamoLinkStore('links', send, { deletedLinkRecoveryDays: 7 }, newCode) }
}

function item(code: string, destination = 'https://x.test/') {
  return { ...linkKey(code), code, destination, status: 'active', createdAt: NOW }
}

function enc(value: unknown): string {
  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString(
    'base64url',
  )
}

const CHECKED = { redirectChain: ['x.test/'], lastCheckedAt: NOW }

describe('create', () => {
  it('puts a custom code once', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    const result = await store.create({
      code: 'my-link',
      destination: 'https://x.test/',
      ...CHECKED,
      ownerId: '1234567890',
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
        redirectChain: ['x.test/'],
        lastCheckedAt: NOW,
        status: 'active',
        ownerId: '1234567890',
        createdAt: NOW,
        gsi1pk: 'OWNER#1234567890',
        gsi1sk: '2026-12-02T10:00:00.000Z#my-link',
        search: 'my-link https://x.test/',
        gsi2pk: 'LINK',
        gsi2sk: '2026-12-02T10:00:00.000Z#my-link',
      },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(result).toEqual({
      ok: true,
      link: {
        code: 'my-link',
        destination: 'https://x.test/',
        redirectChain: ['x.test/'],
        lastCheckedAt: NOW,
        status: 'active',
        ownerId: '1234567890',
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
      ...CHECKED,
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
    const result = await store.create({
      destination: 'https://x.test/',
      ...CHECKED,
      ownerId: 's',
      now: NOW,
    })
    const puts = send.mock.calls.map(
      ([c]) => (c.input as unknown as { Item: { code: string } }).Item.code,
    )
    expect(puts).toEqual(['aaaaaaa', 'bbbbbbb'])
    expect(result.ok && result.link.code).toBe('bbbbbbb')
  })

  it('gives up after five conflicts', async () => {
    const { send, store } = setup(() => 'ccccccc')
    send.mockRejectedValue(conflict())
    const result = await store.create({
      destination: 'https://x.test/',
      ...CHECKED,
      ownerId: 's',
      now: NOW,
    })
    expect(result).toEqual({ ok: false, reason: 'code_generation_failed' })
    expect(send).toHaveBeenCalledTimes(5)
  })

  it('propagates other errors', async () => {
    const { send, store } = setup()
    send.mockRejectedValue(new Error('boom'))
    await expect(
      store.create({
        code: 'abc',
        destination: 'https://x.test/',
        ...CHECKED,
        ownerId: 's',
        now: NOW,
      }),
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
  const OWNERS = ['g1', 's1', 'seed-script']
  const ALL_ABSENT =
    'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(ownerDisabled) AND ' +
    'attribute_not_exists(adminDisabled) AND attribute_not_exists(safetyDisabled) AND ' +
    'attribute_not_exists(deletedAt) AND attribute_not_exists(purging)'
  const hold = { source: 'webrisk', threats: ['MALWARE'], at: NOW, notice: 'n' }
  const PLAIN = 'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(deletedAt)'

  function flagUpdate(stored: Record<string, unknown> | undefined) {
    const { send, store } = setup()
    send
      .mockResolvedValueOnce(stored ? { Item: stored } : {})
      .mockResolvedValueOnce({ Attributes: item('abc') })
    return { send, store, input: () => send.mock.calls[1]![0].input as Record<string, unknown> }
  }

  it('writes the check result with the destination', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Attributes: item('abc') })
    await store.update('abc', { destination: 'https://x.test/', ...CHECKED }, OWNERS, NOW)
    const command = send.mock.calls[0]![0]
    expect(command.input).toEqual({
      TableName: 'links',
      Key: linkKey('abc'),
      UpdateExpression:
        'SET updatedAt = :now, destination = :destination, destinationEditedAt = :now, #search = :search, ' +
        'redirectChain = :chain, lastCheckedAt = :checked',
      ConditionExpression: PLAIN,
      ExpressionAttributeNames: { '#s': 'status', '#search': 'search' },
      ReturnValues: 'ALL_NEW',
      ExpressionAttributeValues: {
        ':now': NOW,
        ':removed': 'removed',
        ':destination': 'https://x.test/',
        ':search': 'abc https://x.test/',
        ':chain': ['x.test/'],
        ':checked': NOW,
      },
    })
  })

  it('changes only the destination without a read', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Attributes: item('abc') })
    await store.update('abc', { destination: 'https://x.test/' }, OWNERS, NOW)
    expect(send).toHaveBeenCalledTimes(1)
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(UpdateCommand)
    expect(command.input).toEqual({
      TableName: 'links',
      Key: linkKey('abc'),
      UpdateExpression:
        'SET updatedAt = :now, destination = :destination, destinationEditedAt = :now, ' +
        '#search = :search',
      ConditionExpression: PLAIN,
      ExpressionAttributeNames: { '#s': 'status', '#search': 'search' },
      ExpressionAttributeValues: {
        ':now': NOW,
        ':removed': 'removed',
        ':destination': 'https://x.test/',
        ':search': 'abc https://x.test/',
      },
      ReturnValues: 'ALL_NEW',
    })
  })

  it('owner disables an own active legacy link', async () => {
    const { send, store, input } = flagUpdate({ ...item('abc'), ownerId: 'g1' })
    await store.update('abc', { disabled: true }, OWNERS, NOW)
    expect(send.mock.calls[0]![0]).toBeInstanceOf(GetCommand)
    expect(send.mock.calls[1]![0]).toBeInstanceOf(UpdateCommand)
    expect(input()).toEqual({
      TableName: 'links',
      Key: linkKey('abc'),
      UpdateExpression:
        'SET updatedAt = :now, #s = :status, ownerDisabled = :true REMOVE disabledReason',
      ConditionExpression: `${ALL_ABSENT} AND ownerId = :owner`,
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: {
        ':now': NOW,
        ':removed': 'removed',
        ':status': 'disabled',
        ':true': true,
        ':owner': 'g1',
      },
      ReturnValues: 'ALL_NEW',
    })
  })

  it('enables a legacy disabled seed-script link', async () => {
    const { store, input } = flagUpdate({
      ...item('abc'),
      status: 'disabled',
      ownerId: 'seed-script',
      disabledReason: 'admin',
    })
    await store.update('abc', { disabled: false }, OWNERS, NOW)
    expect(input()).toMatchObject({
      UpdateExpression: 'SET updatedAt = :now, #s = :status REMOVE disabledReason',
      ConditionExpression: `${ALL_ABSENT} AND ownerId = :owner`,
      ExpressionAttributeValues: {
        ':now': NOW,
        ':removed': 'removed',
        ':status': 'active',
        ':owner': 'seed-script',
      },
    })
    expect(input().ExpressionAttributeValues).not.toHaveProperty(':true')
  })

  it('owner enables an own owner-disabled link', async () => {
    const { store, input } = flagUpdate({
      ...item('abc'),
      status: 'disabled',
      ownerId: 'g1',
      ownerDisabled: true,
    })
    await store.update('abc', { disabled: false }, OWNERS, NOW)
    expect(input()).toMatchObject({
      UpdateExpression: 'SET updatedAt = :now, #s = :status REMOVE disabledReason, ownerDisabled',
      ConditionExpression:
        'attribute_exists(pk) AND #s <> :removed AND attribute_exists(ownerDisabled) AND ' +
        'attribute_not_exists(adminDisabled) AND attribute_not_exists(safetyDisabled) AND ' +
        'attribute_not_exists(deletedAt) AND attribute_not_exists(purging) AND ownerId = :owner',
      ExpressionAttributeValues: { ':status': 'active' },
    })
  })

  it('admin disables another owner link', async () => {
    const { store, input } = flagUpdate({ ...item('abc'), ownerId: 'g9' })
    await store.update('abc', { disabled: true }, OWNERS, NOW)
    expect(input()).toMatchObject({
      UpdateExpression:
        'SET updatedAt = :now, #s = :status, adminDisabled = :true REMOVE disabledReason',
      ExpressionAttributeValues: { ':status': 'disabled', ':true': true, ':owner': 'g9' },
    })
  })

  it('admin enable keeps a safety hold', async () => {
    const { store, input } = flagUpdate({
      ...item('abc'),
      status: 'disabled',
      ownerId: 'g9',
      adminDisabled: true,
      safetyDisabled: hold,
    })
    await store.update('abc', { disabled: false }, OWNERS, NOW)
    expect(input()).toMatchObject({
      UpdateExpression: 'SET updatedAt = :now, #s = :status REMOVE disabledReason, adminDisabled',
      ConditionExpression:
        'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(ownerDisabled) AND ' +
        'attribute_exists(adminDisabled) AND attribute_exists(safetyDisabled) AND ' +
        'attribute_not_exists(deletedAt) AND attribute_not_exists(purging) AND ownerId = :owner',
      ExpressionAttributeValues: { ':status': 'disabled' },
    })
    expect(input().ExpressionAttributeValues).not.toHaveProperty(':true')
  })

  it('guards a link without an owner', async () => {
    const { store, input } = flagUpdate(item('abc'))
    await store.update('abc', { disabled: true }, OWNERS, NOW)
    expect(input()).toMatchObject({
      UpdateExpression:
        'SET updatedAt = :now, #s = :status, adminDisabled = :true REMOVE disabledReason',
      ConditionExpression: `${ALL_ABSENT} AND attribute_not_exists(ownerId)`,
    })
    expect(input().ExpressionAttributeValues).not.toHaveProperty(':owner')
  })

  it('reports not_found without an update', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    expect(await store.update('abc', { disabled: true }, OWNERS, NOW)).toEqual({
      ok: false,
      reason: 'not_found',
    })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('reports link_removed without an update', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { ...item('abc'), status: 'removed' } })
    expect(await store.update('abc', { disabled: true }, OWNERS, NOW)).toEqual({
      ok: false,
      reason: 'link_removed',
    })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('reports a conflict when the re-read link is active', async () => {
    const { send, store } = setup()
    send
      .mockResolvedValueOnce({ Item: { ...item('abc'), ownerId: 'g1' } })
      .mockRejectedValueOnce(conflict())
      .mockResolvedValueOnce({ Item: { ...item('abc'), ownerId: 'g1' } })
    expect(await store.update('abc', { disabled: true }, OWNERS, NOW)).toEqual({
      ok: false,
      reason: 'conflict',
    })
  })

  it('rethrows other errors', async () => {
    const { send, store } = setup()
    const error = new Error('boom')
    send.mockRejectedValueOnce(error)
    await expect(store.update('abc', { destination: 'https://x.test/' }, OWNERS, NOW)).rejects.toBe(
      error,
    )
  })

  it('guards a member destination change with owner, lock and cooldown clauses', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Attributes: item('abc') })
    const cutoff = '2026-12-01T10:00:00.000Z'
    await store.update('abc', { destination: 'https://x.test/' }, ['g1'], NOW, {
      owner: 'g1',
      cutoff,
    })
    expect(send.mock.calls[0]![0].input).toMatchObject({
      ConditionExpression:
        `${PLAIN} AND ownerId = :owner AND attribute_not_exists(safetyDisabled) AND ` +
        'attribute_not_exists(adminDisabled) AND (attribute_not_exists(destinationEditedAt) OR ' +
        'destinationEditedAt <= :cutoff)',
      ExpressionAttributeValues: { ':owner': 'g1', ':cutoff': cutoff },
    })
  })

  it('adds the cooldown clause to a member flag write with a destination', async () => {
    const { store, input } = flagUpdate({ ...item('abc'), ownerId: 'g1' })
    const cutoff = '2026-12-01T10:00:00.000Z'
    await store.update('abc', { destination: 'https://x.test/', disabled: true }, ['g1'], NOW, {
      owner: 'g1',
      cutoff,
    })
    expect(input()).toMatchObject({
      UpdateExpression:
        'SET updatedAt = :now, destination = :destination, destinationEditedAt = :now, #search = :search, ' +
        '#s = :status, ownerDisabled = :true REMOVE disabledReason',
      ConditionExpression:
        `${ALL_ABSENT} AND ownerId = :owner AND (attribute_not_exists(destinationEditedAt) OR ` +
        'destinationEditedAt <= :cutoff)',
      ExpressionAttributeValues: { ':owner': 'g1', ':cutoff': cutoff },
    })
  })

  it('refuses a member flag write on another owner or a locked link without an update', async () => {
    const other = setup()
    other.send.mockResolvedValueOnce({ Item: { ...item('abc'), ownerId: 'g9' } })
    expect(
      await other.store.update('abc', { disabled: true }, ['g1'], NOW, { owner: 'g1' }),
    ).toEqual({ ok: false, reason: 'not_found' })
    expect(other.send).toHaveBeenCalledTimes(1)
    const locked = setup()
    locked.send.mockResolvedValueOnce({
      Item: { ...item('abc'), ownerId: 'g1', status: 'disabled', adminDisabled: true },
    })
    expect(
      await locked.store.update('abc', { disabled: true }, ['g1'], NOW, { owner: 'g1' }),
    ).toEqual({ ok: false, reason: 'conflict' })
    expect(locked.send).toHaveBeenCalledTimes(1)
  })

  it('reports not_found and link_removed after a destination conflict', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({})
    expect(await store.update('abc', { destination: 'https://x.test/' }, OWNERS, NOW)).toEqual({
      ok: false,
      reason: 'not_found',
    })
    send
      .mockRejectedValueOnce(conflict())
      .mockResolvedValueOnce({ Item: { ...item('abc'), status: 'removed' } })
    expect(await store.update('abc', { destination: 'https://x.test/' }, OWNERS, NOW)).toEqual({
      ok: false,
      reason: 'link_removed',
    })
  })
})

describe('listByOwner', () => {
  it('queries the owner index newest first and passes the cursor', async () => {
    const { send, store } = setup()
    const nextKey = { ...linkKey('abc'), gsi1pk: 'OWNER#g1', gsi1sk: `${NOW}#abc` }
    send.mockResolvedValue({
      Items: [
        {
          ...item('abc'),
          gsi1pk: 'OWNER#g1',
          gsi1sk: `${NOW}#abc`,
          purging: true,
          search: 'abc https://x.test/',
          gsi2pk: 'LINK',
          gsi2sk: `${NOW}#abc`,
        },
      ],
      LastEvaluatedKey: nextKey,
    })
    const page = await store.listByOwner('g1', nextKey)
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(QueryCommand)
    expect(command.input).toEqual({
      TableName: 'links',
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk',
      ExpressionAttributeValues: { ':pk': 'OWNER#g1' },
      ScanIndexForward: false,
      Limit: 100,
      ExclusiveStartKey: nextKey,
    })
    expect(page).toEqual({
      links: [{ code: 'abc', destination: 'https://x.test/', status: 'active', createdAt: NOW }],
      nextKey,
    })
  })

  it('omits the start key and nextKey on the first and last page', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    expect(await store.listByOwner('g1')).toEqual({ links: [] })
    expect(send.mock.calls[0]![0].input).not.toHaveProperty('ExclusiveStartKey')
  })
})

function queryInput(send: ReturnType<typeof setup>['send']) {
  return (send.mock.calls[0]![0] as QueryCommand).input
}

const HOLD = 'attribute_exists(safetyDisabled) AND attribute_not_exists(deletedAt)'

describe('ownerLinks', () => {
  it('queries the owner index newest first and hides deleted links by default', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    expect(await store.ownerLinks('g1', {})).toEqual({ links: [] })
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(QueryCommand)
    expect(command.input).toMatchObject({
      TableName: 'links',
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk',
      ExpressionAttributeValues: { ':pk': 'OWNER#g1' },
      ScanIndexForward: false,
      Limit: 100,
      FilterExpression: '(attribute_not_exists(deletedAt))',
    })
    expect(command.input).not.toHaveProperty('ExclusiveStartKey')
  })

  it('lists only deleted links when deleted is true', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    await store.ownerLinks('g1', { deleted: true })
    expect(queryInput(send).FilterExpression).toBe('(attribute_exists(deletedAt))')
  })

  it('joins the deleted, status and search clauses', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    await store.ownerLinks('g1', { status: 'hold', q: 'abc', deleted: false })
    const input = queryInput(send)
    expect(input.FilterExpression).toBe(
      `(attribute_not_exists(deletedAt)) AND (${HOLD}) AND (contains(#search, :q))`,
    )
    expect(input.ExpressionAttributeNames).toEqual({ '#search': 'search' })
    expect(input.ExpressionAttributeValues).toEqual({ ':pk': 'OWNER#g1', ':q': 'abc' })
  })

  it('passes the start key and returns the owner index next key', async () => {
    const { send, store } = setup()
    const startKey = { ...linkKey('abc'), gsi1pk: 'OWNER#g1', gsi1sk: `${NOW}#abc` }
    const last = { ...linkKey('def'), gsi1pk: 'OWNER#g1', gsi1sk: `${NOW}#def` }
    send.mockResolvedValue({ Items: [item('def')], LastEvaluatedKey: last })
    send.mockResolvedValueOnce({
      Items: Array.from({ length: 25 }, (_, i) => ({
        ...item(`c${i}`),
        gsi1pk: 'OWNER#g1',
        gsi1sk: `${NOW}#c${i}`,
      })),
      LastEvaluatedKey: last,
    })
    const page = await store.ownerLinks('g1', {}, startKey)
    expect(queryInput(send).ExclusiveStartKey).toEqual(startKey)
    expect(page.links).toHaveLength(25)
    expect(page.nextKey).toEqual(last)
  })
})

describe('allLinks', () => {
  it('queries the All links index newest first with no filter', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    expect(await store.allLinks({})).toEqual({ links: [] })
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(QueryCommand)
    expect(command.input).toEqual({
      TableName: 'links',
      IndexName: 'gsi2',
      KeyConditionExpression: 'gsi2pk = :pk',
      ExpressionAttributeValues: { ':pk': 'LINK' },
      ScanIndexForward: false,
      Limit: 100,
    })
  })

  it.each([
    ['active', '#s = :active', { '#s': 'status' }, { ':active': 'active' }],
    [
      'paused',
      '#s = :disabled AND attribute_not_exists(safetyDisabled) AND attribute_not_exists(adminDisabled) AND attribute_not_exists(deletedAt)',
      { '#s': 'status' },
      { ':disabled': 'disabled' },
    ],
    ['hold', HOLD, undefined, {}],
    [
      'admin',
      'attribute_exists(adminDisabled) AND attribute_not_exists(safetyDisabled) AND attribute_not_exists(deletedAt)',
      undefined,
      {},
    ],
    [
      'removed',
      '#s = :removed AND attribute_not_exists(deletedAt) AND attribute_not_exists(safetyDisabled) AND attribute_not_exists(adminDisabled)',
      { '#s': 'status' },
      { ':removed': 'removed' },
    ],
  ] as const)('filters status %s', async (status, expression, names, values) => {
    const { send, store } = setup()
    send.mockResolvedValue({})
    await store.allLinks({ status })
    const input = queryInput(send)
    expect(input.FilterExpression).toBe(`(${expression})`)
    expect(input.ExpressionAttributeValues).toEqual({ ':pk': 'LINK', ...values })
    if (names) expect(input.ExpressionAttributeNames).toEqual(names)
    else expect(input.ExpressionAttributeNames ?? {}).not.toHaveProperty('#s')
  })

  it('strips key attributes and returns the All links next key', async () => {
    const { send, store } = setup()
    const rows = Array.from({ length: 26 }, (_, i) => ({
      ...item(`c${i}`),
      gsi1pk: 'OWNER#g1',
      gsi1sk: `${NOW}#c${i}`,
      gsi2pk: 'LINK',
      gsi2sk: `${NOW}#c${i}`,
      search: `c${i} https://x.test/`,
      purging: true,
    }))
    send.mockResolvedValue({ Items: rows })
    const page = await store.allLinks({ q: 'x.test' })
    expect(page.links).toHaveLength(25)
    expect(page.links[0]).toEqual({
      code: 'c0',
      destination: 'https://x.test/',
      status: 'active',
      createdAt: NOW,
    })
    expect(page.nextKey).toEqual({
      ...linkKey('c24'),
      gsi2pk: 'LINK',
      gsi2sk: `${NOW}#c24`,
    })
    expect(queryInput(send).FilterExpression).toBe('(contains(#search, :q))')
  })
})

describe('clearSafety', () => {
  const webrisk: SafetyHold = { source: 'webrisk', threats: ['MALWARE'], at: NOW, notice: 'n' }

  it('removes the hold and re-derives the status', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Attributes: item('abc') })
    const link = { ...item('abc'), status: 'disabled' as const, safetyDisabled: webrisk }
    await store.clearSafety('abc', link, NOW)
    expect(send.mock.calls[0]![0].input).toEqual({
      TableName: 'links',
      Key: linkKey('abc'),
      UpdateExpression: 'SET #s = :status, updatedAt = :now REMOVE safetyDisabled',
      ConditionExpression:
        'attribute_exists(safetyDisabled) AND #s <> :removed AND safetyDisabled.#src <> :blocklist',
      ExpressionAttributeNames: { '#s': 'status', '#src': 'source' },
      ExpressionAttributeValues: {
        ':status': 'active',
        ':now': NOW,
        ':removed': 'removed',
        ':blocklist': 'blocklist',
      },
      ReturnValues: 'ALL_NEW',
    })
    await store.clearSafety('abc', { ...link, ownerDisabled: true }, NOW)
    expect(send.mock.calls[1]![0].input).toMatchObject({
      ExpressionAttributeValues: { ':status': 'disabled' },
    })
  })
})

describe('softDelete', () => {
  it('stamps deletedAt for the admin', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Attributes: { ...item('abc'), deletedAt: NOW, status: 'disabled' } })
    const result = await store.softDelete('abc', NOW)
    expect(send.mock.calls[0]![0].input).toEqual({
      TableName: 'links',
      Key: linkKey('abc'),
      UpdateExpression: 'SET deletedAt = :now, #s = :disabled, updatedAt = :now',
      ConditionExpression:
        'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(deletedAt)',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':now': NOW, ':disabled': 'disabled', ':removed': 'removed' },
      ReturnValues: 'ALL_NEW',
    })
    expect(result.ok && result.link.deletedAt).toBe(NOW)
  })

  it('adds owner and lock clauses for a member', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Attributes: item('abc') })
    await store.softDelete('abc', NOW, 'g1')
    expect(send.mock.calls[0]![0].input).toMatchObject({
      ConditionExpression:
        'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(deletedAt) AND ' +
        'ownerId = :owner AND attribute_not_exists(safetyDisabled) AND ' +
        'attribute_not_exists(adminDisabled)',
      ExpressionAttributeValues: { ':owner': 'g1' },
    })
  })

  it('reports not_found and conflict', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({})
    expect(await store.softDelete('abc', NOW)).toEqual({ ok: false, reason: 'not_found' })
    send
      .mockRejectedValueOnce(conflict())
      .mockResolvedValueOnce({ Item: { ...item('abc'), deletedAt: NOW } })
    expect(await store.softDelete('abc', NOW)).toEqual({ ok: false, reason: 'conflict' })
  })
})

describe('restore', () => {
  const NOW_MS = Date.parse(NOW)
  const deletedAt = '2026-11-26T10:00:00.000Z'

  it('removes deletedAt with the flags as read', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Attributes: item('abc') })
    const link = {
      ...item('abc'),
      status: 'disabled' as const,
      deletedAt,
      ownerDisabled: true as const,
    }
    await store.restore('abc', link, NOW_MS, 'g1')
    expect(send.mock.calls[0]![0].input).toEqual({
      TableName: 'links',
      Key: linkKey('abc'),
      UpdateExpression: 'REMOVE deletedAt SET #s = :status, updatedAt = :now',
      ConditionExpression:
        'deletedAt = :deletedAt AND deletedAt > :cutoff AND attribute_not_exists(purging) AND ' +
        'attribute_exists(ownerDisabled) AND attribute_not_exists(adminDisabled) AND ' +
        'attribute_not_exists(safetyDisabled) AND ownerId = :owner',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: {
        ':status': 'disabled',
        ':now': NOW,
        ':deletedAt': deletedAt,
        ':cutoff': '2026-11-25T10:00:00.000Z',
        ':owner': 'g1',
      },
      ReturnValues: 'ALL_NEW',
    })
  })

  it('makes a flagless link active and has no owner clause for the admin', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Attributes: item('abc') })
    await store.restore('abc', { ...item('abc'), status: 'disabled', deletedAt }, NOW_MS)
    const input = send.mock.calls[0]![0].input as { ExpressionAttributeValues: object }
    expect(input.ExpressionAttributeValues).toMatchObject({ ':status': 'active' })
    expect(input.ExpressionAttributeValues).not.toHaveProperty(':owner')
  })
})

describe('linkIndexFields', () => {
  it('builds the search text and all-links keys', () => {
    expect(linkIndexFields('abc', undefined, 'T')).toEqual({
      search: 'abc',
      gsi2pk: 'LINK',
      gsi2sk: 'T#abc',
    })
  })
})
