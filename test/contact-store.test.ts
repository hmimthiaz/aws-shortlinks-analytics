import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
  TransactionConflictException,
} from '@aws-sdk/client-dynamodb'
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocCommand, DocOutput, DocSend } from '../functions/app/dynamo.js'
import { dynamoContactStore, type NewMessage } from '../functions/app/contact-store.js'

const NOW = Date.parse('2026-12-03T10:00:00.000Z')
const LIMITS = { contactAssessmentsPerDay: 2, contactMessagesPerDay: 2, contactMessageDays: 30 }

const MESSAGE: NewMessage = {
  id: 'sub1',
  topic: 'harm',
  name: 'Ann Lee',
  email: 'Ann@X.test',
  message: 'Please look at this link.',
  shortLink: 'abc123',
  score: 0.9,
}

function ccf() {
  return new ConditionalCheckFailedException({ message: 'x', $metadata: {} })
}

function conflict() {
  return new TransactionConflictException({ message: 'x', $metadata: {} })
}

function cancelled(codes: string[]) {
  return new TransactionCanceledException({
    message: 'x',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  })
}

function setup(timeZone = 'UTC') {
  const send = vi.fn<DocSend>()
  return {
    send,
    store: dynamoContactStore({ tableName: 'data', send, timeZone, limits: LIMITS }),
  }
}

type Item = Record<string, unknown>
type Expr = { ConditionExpression?: string; ExpressionAttributeValues?: Record<string, unknown> }

// An in-memory table that understands exactly the expressions the contact store sends.
function fakeTable() {
  const items = new Map<string, Item>()
  const id = (key: Record<string, unknown>) => `${String(key.pk)}|${String(key.sk)}`

  function holds(item: Item | undefined, input: Expr): boolean {
    const values = input.ExpressionAttributeValues ?? {}
    switch (input.ConditionExpression) {
      case undefined:
        return true
      case 'attribute_not_exists(pk)':
        return item === undefined
      case 'attribute_not_exists(pk) OR (#state = :pending AND claimedAt < :stale)':
        return (
          item === undefined ||
          (item.state === values[':pending'] && Number(item.claimedAt) < Number(values[':stale']))
        )
      case '#state = :pending':
        return item?.state === values[':pending']
      case 'attribute_not_exists(messages) OR messages < :max':
        return item?.messages === undefined || Number(item.messages) < Number(values[':max'])
      case 'attribute_not_exists(assessments) OR assessments < :max':
        return item?.assessments === undefined || Number(item.assessments) < Number(values[':max'])
      default:
        throw new Error(`unknown condition ${input.ConditionExpression}`)
    }
  }

  function updated(
    key: Record<string, unknown>,
    input: Expr & { UpdateExpression?: string },
  ): Item {
    const values = input.ExpressionAttributeValues ?? {}
    const item: Item = { ...(items.get(id(key)) ?? key) }
    const added = /^ADD (\w+) :one/.exec(input.UpdateExpression ?? '')?.[1]
    if (added) item[added] = Number(item[added] ?? 0) + 1
    if (input.UpdateExpression?.includes('#ttl = if_not_exists')) item.ttl ??= values[':ttl']
    if (input.UpdateExpression?.startsWith('SET #state = :done')) {
      item.state = values[':done']
      item.ttl = values[':ttl']
    }
    return item
  }

  const send = vi.fn((command: DocCommand): Promise<DocOutput> => {
    if (command instanceof PutCommand) {
      const input = command.input
      if (!holds(items.get(id(input.Item ?? {})), input)) return Promise.reject(ccf())
      items.set(id(input.Item ?? {}), input.Item ?? {})
      return Promise.resolve({})
    }
    if (command instanceof GetCommand) {
      return Promise.resolve({ Item: items.get(id(command.input.Key ?? {})) })
    }
    if (command instanceof DeleteCommand) {
      const input = command.input
      if (!holds(items.get(id(input.Key ?? {})), input)) return Promise.reject(ccf())
      items.delete(id(input.Key ?? {}))
      return Promise.resolve({})
    }
    if (command instanceof UpdateCommand) {
      const input = command.input
      if (!holds(items.get(id(input.Key ?? {})), input)) return Promise.reject(ccf())
      items.set(id(input.Key ?? {}), updated(input.Key ?? {}, input))
      return Promise.resolve({})
    }
    if (command instanceof TransactWriteCommand) {
      const writes = command.input.TransactItems ?? []
      const codes = writes.map((write) => {
        const op = write.Put ?? write.Update
        const key = write.Put?.Item ?? write.Update?.Key ?? {}
        return op && holds(items.get(id(key)), op) ? 'None' : 'ConditionalCheckFailed'
      })
      if (codes.includes('ConditionalCheckFailed')) return Promise.reject(cancelled(codes))
      for (const write of writes) {
        if (write.Put) items.set(id(write.Put.Item ?? {}), write.Put.Item ?? {})
        if (write.Update) {
          items.set(id(write.Update.Key ?? {}), updated(write.Update.Key ?? {}, write.Update))
        }
      }
      return Promise.resolve({})
    }
    return Promise.reject(new Error('unexpected command'))
  })

  return {
    items,
    store: dynamoContactStore({ tableName: 'data', send, timeZone: 'UTC', limits: LIMITS }),
  }
}

describe('contact store against an in-memory table', () => {
  it('claims new, then pending; done after store; new again after release', async () => {
    const { store } = fakeTable()
    expect(await store.claim('a', NOW)).toBe('new')
    expect(await store.claim('a', NOW + 1000)).toBe('pending')
    await store.release('a')
    expect(await store.claim('a', NOW + 2000)).toBe('new')
    expect(await store.store({ ...MESSAGE, id: 'a' }, NOW + 3000)).toBe('stored')
    expect(await store.claim('a', NOW + 4000)).toBe('done')
    await store.release('a')
    expect(await store.claim('a', NOW + 5000)).toBe('done')
  })

  it('takes over a pending claim older than a minute', async () => {
    const { store } = fakeTable()
    expect(await store.claim('a', NOW)).toBe('new')
    expect(await store.claim('a', NOW + 60_000)).toBe('pending')
    expect(await store.claim('a', NOW + 60_001)).toBe('new')
  })

  it('answers duplicate for a second store and leaves the counter alone', async () => {
    const { store, items } = fakeTable()
    await store.claim(MESSAGE.id, NOW)
    expect(await store.store(MESSAGE, NOW)).toBe('stored')
    expect(await store.store(MESSAGE, NOW)).toBe('duplicate')
    expect(items.get('COUNT#2026-12-03|CONTACT')?.messages).toBe(1)
  })

  it('answers cap once the daily message limit is reached', async () => {
    const { store, items } = fakeTable()
    for (const id of ['m1', 'm2', 'm3']) await store.claim(id, NOW)
    expect(await store.store({ ...MESSAGE, id: 'm1' }, NOW)).toBe('stored')
    expect(await store.store({ ...MESSAGE, id: 'm2' }, NOW)).toBe('stored')
    expect(await store.store({ ...MESSAGE, id: 'm3' }, NOW)).toBe('cap')
    expect(items.has('MESSAGE#m3|MESSAGE')).toBe(false)
    expect(items.get('SUBMISSION#m3|SUBMISSION')?.state).toBe('pending')
  })

  it('marks a claim done after its message was already stored, so a replay answers done', async () => {
    const { store, items } = fakeTable()
    await store.claim(MESSAGE.id, NOW)
    expect(await store.store(MESSAGE, NOW)).toBe('stored')
    items.delete('SUBMISSION#sub1|SUBMISSION')
    expect(await store.claim(MESSAGE.id, NOW + 1000)).toBe('new')
    expect(await store.store(MESSAGE, NOW + 1000)).toBe('duplicate')
    await store.complete(MESSAGE.id, NOW + 1000)
    expect(await store.claim(MESSAGE.id, NOW + 2000)).toBe('done')
    await store.complete(MESSAGE.id, NOW + 2000)
    expect(items.get('SUBMISSION#sub1|SUBMISSION')?.state).toBe('done')
  })

  it('refuses assessments past the daily budget', async () => {
    const { store } = fakeTable()
    expect(await store.reserveAssessment(NOW)).toBe(true)
    expect(await store.reserveAssessment(NOW)).toBe(true)
    expect(await store.reserveAssessment(NOW)).toBe(false)
  })
})

describe('store', () => {
  it('sends one transaction: the message Put, the counter Update, the submission Update', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    expect(await store.store(MESSAGE, NOW)).toBe('stored')
    expect(send).toHaveBeenCalledTimes(1)
    const command = send.mock.calls[0]?.[0]
    expect(command).toBeInstanceOf(TransactWriteCommand)
    const [put, counter, submission] = (command as TransactWriteCommand).input.TransactItems ?? []
    expect(put?.Put?.ConditionExpression).toBe('attribute_not_exists(pk)')
    const expiresAt = NOW + 30 * 86_400_000
    expect(put?.Put?.Item).toEqual({
      pk: 'MESSAGE#sub1',
      sk: 'MESSAGE',
      gsi1pk: 'MESSAGES',
      gsi1sk: '2026-12-03T10:00:00.000Z#sub1',
      id: 'sub1',
      receivedAt: '2026-12-03T10:00:00.000Z',
      topic: 'harm',
      name: 'Ann Lee',
      email: 'Ann@X.test',
      message: 'Please look at this link.',
      shortLink: 'abc123',
      score: 0.9,
      read: false,
      expiresAt,
      ttl: Math.ceil(expiresAt / 1000),
      search: 'ann lee ann@x.test abc123',
    })
    for (const key of ['ip', 'userAgent', 'token']) {
      expect(put?.Put?.Item).not.toHaveProperty(key)
    }
    expect(counter?.Update).toMatchObject({
      Key: { pk: 'COUNT#2026-12-03', sk: 'CONTACT' },
      UpdateExpression: 'ADD messages :one SET #ttl = if_not_exists(#ttl, :ttl)',
      ConditionExpression: 'attribute_not_exists(messages) OR messages < :max',
      ExpressionAttributeValues: { ':one': 1, ':max': 2, ':ttl': NOW / 1000 + 3 * 86_400 },
    })
    expect(submission?.Update).toMatchObject({
      Key: { pk: 'SUBMISSION#sub1', sk: 'SUBMISSION' },
      UpdateExpression: 'SET #state = :done, #ttl = :ttl',
      ConditionExpression: '#state = :pending',
      ExpressionAttributeValues: { ':done': 'done', ':ttl': NOW / 1000 + 86_400 },
    })
  })

  it('leaves shortLink out when not set', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    await store.store({ ...MESSAGE, shortLink: undefined }, NOW)
    const command = send.mock.calls[0]?.[0] as TransactWriteCommand
    const item = command.input.TransactItems?.[0]?.Put?.Item
    expect(item).not.toHaveProperty('shortLink')
    expect(item?.search).toBe('ann lee ann@x.test')
  })

  it.each([
    [['ConditionalCheckFailed', 'None', 'None'], 'duplicate'],
    [['None', 'None', 'ConditionalCheckFailed'], 'duplicate'],
    [['None', 'ConditionalCheckFailed', 'None'], 'cap'],
  ])('maps cancellation reasons %j to %s', async (codes, outcome) => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(cancelled(codes))
    expect(await store.store(MESSAGE, NOW)).toBe(outcome)
  })

  it('retries a transaction conflict with the same command, up to three attempts', async () => {
    const { send, store } = setup()
    const busy = cancelled(['None', 'TransactionConflict', 'None'])
    send.mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockResolvedValueOnce({})
    expect(await store.store(MESSAGE, NOW)).toBe('stored')
    expect(send).toHaveBeenCalledTimes(3)
    expect(send.mock.calls[1]?.[0]).toBe(send.mock.calls[0]?.[0])
    expect(send.mock.calls[2]?.[0]).toBe(send.mock.calls[0]?.[0])
  })

  it('rethrows a conflict that outlasts three attempts', async () => {
    const { send, store } = setup()
    const busy = cancelled(['None', 'TransactionConflict', 'None'])
    send.mockRejectedValue(busy)
    await expect(store.store(MESSAGE, NOW)).rejects.toBe(busy)
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('does not retry a failed condition next to a conflict', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(cancelled(['None', 'ConditionalCheckFailed', 'TransactionConflict']))
    expect(await store.store(MESSAGE, NOW)).toBe('cap')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('rethrows other cancellations and other errors', async () => {
    const { send, store } = setup()
    const other = cancelled(['None', 'ThrottlingError', 'None'])
    send.mockRejectedValueOnce(other)
    await expect(store.store(MESSAGE, NOW)).rejects.toBe(other)
    expect(send).toHaveBeenCalledTimes(1)
    const boom = new Error('boom')
    send.mockRejectedValueOnce(boom)
    await expect(store.store(MESSAGE, NOW)).rejects.toBe(boom)
  })
})

describe('claim and release', () => {
  it('puts a pending submission under the takeover condition', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    expect(await store.claim('sub1', NOW)).toBe('new')
    const command = send.mock.calls[0]?.[0]
    expect(command).toBeInstanceOf(PutCommand)
    expect((command as PutCommand).input).toMatchObject({
      Item: {
        pk: 'SUBMISSION#sub1',
        sk: 'SUBMISSION',
        state: 'pending',
        claimedAt: NOW,
        ttl: NOW / 1000 + 86_400,
      },
      ConditionExpression: 'attribute_not_exists(pk) OR (#state = :pending AND claimedAt < :stale)',
      ExpressionAttributeValues: { ':pending': 'pending', ':stale': NOW - 60_000 },
    })
  })

  it('reads the claim consistently after a failed condition', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(ccf()).mockResolvedValueOnce({ Item: { state: 'done' } })
    expect(await store.claim('sub1', NOW)).toBe('done')
    const get = send.mock.calls[1]?.[0]
    expect(get).toBeInstanceOf(GetCommand)
    expect((get as GetCommand).input).toMatchObject({
      Key: { pk: 'SUBMISSION#sub1', sk: 'SUBMISSION' },
      ConsistentRead: true,
    })

    send.mockRejectedValueOnce(ccf()).mockResolvedValueOnce({ Item: { state: 'pending' } })
    expect(await store.claim('sub1', NOW)).toBe('pending')
  })

  it('rethrows errors other than a failed condition', async () => {
    const { send, store } = setup()
    const boom = new Error('boom')
    send.mockRejectedValueOnce(boom)
    await expect(store.claim('sub1', NOW)).rejects.toBe(boom)
  })

  it('releases only a pending claim and swallows a failed condition', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(ccf())
    await expect(store.release('sub1')).resolves.toBeUndefined()
    const command = send.mock.calls[0]?.[0]
    expect(command).toBeInstanceOf(DeleteCommand)
    expect((command as DeleteCommand).input).toMatchObject({
      Key: { pk: 'SUBMISSION#sub1', sk: 'SUBMISSION' },
      ConditionExpression: '#state = :pending',
      ExpressionAttributeValues: { ':pending': 'pending' },
    })
    const boom = new Error('boom')
    send.mockRejectedValueOnce(boom)
    await expect(store.release('sub1')).rejects.toBe(boom)
  })
})

describe('reserveAssessment', () => {
  it('counts against the day in the configured zone', async () => {
    const { send, store } = setup('Asia/Dubai')
    const now = Date.parse('2026-12-03T21:00:00.000Z')
    send.mockResolvedValueOnce({})
    expect(await store.reserveAssessment(now)).toBe(true)
    expect((send.mock.calls[0]?.[0] as UpdateCommand).input).toMatchObject({
      Key: { pk: 'COUNT#2026-12-04', sk: 'CONTACT' },
      UpdateExpression: 'ADD assessments :one SET #ttl = if_not_exists(#ttl, :ttl)',
      ConditionExpression: 'attribute_not_exists(assessments) OR assessments < :max',
      ExpressionAttributeValues: { ':one': 1, ':max': 2, ':ttl': now / 1000 + 3 * 86_400 },
    })
  })

  it('retries a transaction conflict and still answers false on a failed condition', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({})
    expect(await store.reserveAssessment(NOW)).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]?.[0]).toBe(send.mock.calls[0]?.[0])
    send.mockReset()
    send.mockRejectedValueOnce(conflict()).mockRejectedValueOnce(ccf())
    expect(await store.reserveAssessment(NOW)).toBe(false)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('rethrows a conflict that outlasts three attempts', async () => {
    const { send, store } = setup()
    const busy = conflict()
    send.mockRejectedValue(busy)
    await expect(store.reserveAssessment(NOW)).rejects.toBe(busy)
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('returns false on a failed condition and rethrows anything else', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(ccf())
    expect(await store.reserveAssessment(NOW)).toBe(false)
    expect(send).toHaveBeenCalledTimes(1)
    const boom = new Error('boom')
    send.mockRejectedValueOnce(boom)
    await expect(store.reserveAssessment(NOW)).rejects.toBe(boom)
  })

  it('stores messages under the day in the configured zone', async () => {
    const { send, store } = setup('Asia/Dubai')
    send.mockResolvedValueOnce({})
    await store.store(MESSAGE, Date.parse('2026-12-03T21:00:00.000Z'))
    const command = send.mock.calls[0]?.[0] as TransactWriteCommand
    expect(command.input.TransactItems?.[1]?.Update?.Key).toEqual({
      pk: 'COUNT#2026-12-04',
      sk: 'CONTACT',
    })
  })
})

describe('inbox reads and writes', () => {
  const STORED = {
    pk: 'MESSAGE#sub1',
    sk: 'MESSAGE',
    gsi1pk: 'MESSAGES',
    gsi1sk: '2026-12-03T10:00:00.000Z#sub1',
    id: 'sub1',
    receivedAt: '2026-12-03T10:00:00.000Z',
    topic: 'harm',
    name: 'Ann Lee',
    email: 'Ann@X.test',
    message: 'Hi',
    read: false,
    expiresAt: NOW + 1000,
    ttl: 1,
    search: 'ann lee',
  }

  function query(send: ReturnType<typeof setup>['send']): QueryCommand['input'] {
    expect(send).toHaveBeenCalledTimes(1)
    const command = send.mock.calls[0]?.[0]
    expect(command).toBeInstanceOf(QueryCommand)
    return (command as QueryCommand).input
  }

  it('lists newest first on gsi1 with the live filter alone', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [STORED] })
    const { messages, nextKey } = await store.list(undefined, { now: NOW })
    expect(query(send)).toMatchObject({
      TableName: 'data',
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk',
      ScanIndexForward: false,
      FilterExpression: '(expiresAt > :now)',
      ExpressionAttributeValues: { ':pk': 'MESSAGES', ':now': NOW },
    })
    expect(nextKey).toBeUndefined()
    expect(messages).toHaveLength(1)
    for (const key of ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'search', 'ttl']) {
      expect(messages[0]).not.toHaveProperty(key)
    }
    expect(messages[0]).toMatchObject({ id: 'sub1', read: false, topic: 'harm' })
  })

  it('adds topic and search filters with AND and names the topic attribute', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    await store.list(undefined, { topic: 'harm', q: 'ann', now: NOW })
    const input = query(send)
    expect(input.FilterExpression).toBe(
      '(expiresAt > :now) AND (#topic = :topic) AND (contains(#search, :q))',
    )
    expect(input.ExpressionAttributeNames).toEqual({ '#topic': 'topic', '#search': 'search' })
    expect(input.ExpressionAttributeValues).toEqual({
      ':pk': 'MESSAGES',
      ':now': NOW,
      ':topic': 'harm',
      ':q': 'ann',
    })
  })

  it('resumes from a page key', async () => {
    const { send, store } = setup()
    const startKey = { pk: 'MESSAGE#a', sk: 'MESSAGE', gsi1pk: 'MESSAGES', gsi1sk: 'k1' }
    send.mockResolvedValueOnce({ Items: [STORED] })
    await store.list(startKey, { now: NOW })
    expect(query(send).ExclusiveStartKey).toEqual(startKey)
  })

  it('counts unread with one capped COUNT query using #read', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Count: 3, LastEvaluatedKey: { pk: 'x' } })
    expect(await store.countUnread(NOW)).toBe(3)
    expect(query(send)).toMatchObject({
      IndexName: 'gsi1',
      Select: 'COUNT',
      Limit: 100,
      ScanIndexForward: false,
      FilterExpression: '(expiresAt > :now) AND (#read = :unread)',
      ExpressionAttributeNames: { '#read': 'read' },
      ExpressionAttributeValues: { ':pk': 'MESSAGES', ':now': NOW, ':unread': false },
    })
  })

  it('gets one message consistently and hides an expired or missing one', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: STORED })
    const found = await store.get('sub1', NOW)
    expect(found).toMatchObject({ id: 'sub1' })
    expect(found).not.toHaveProperty('pk')
    expect((send.mock.calls[0]?.[0] as GetCommand).input).toMatchObject({
      Key: { pk: 'MESSAGE#sub1', sk: 'MESSAGE' },
      ConsistentRead: true,
    })
    send.mockResolvedValueOnce({ Item: { ...STORED, expiresAt: NOW } })
    expect(await store.get('sub1', NOW)).toBeUndefined()
    send.mockResolvedValueOnce({})
    expect(await store.get('sub1', NOW)).toBeUndefined()
  })

  it('sets read under a live-item condition and answers false when it fails', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    expect(await store.setRead('sub1', true, NOW)).toBe(true)
    expect((send.mock.calls[0]?.[0] as UpdateCommand).input).toMatchObject({
      Key: { pk: 'MESSAGE#sub1', sk: 'MESSAGE' },
      UpdateExpression: 'SET #read = :read',
      ConditionExpression: 'attribute_exists(pk) AND expiresAt > :now',
      ExpressionAttributeNames: { '#read': 'read' },
      ExpressionAttributeValues: { ':read': true, ':now': NOW },
    })
    send.mockRejectedValueOnce(ccf())
    expect(await store.setRead('gone', false, NOW)).toBe(false)
    const boom = new Error('boom')
    send.mockRejectedValueOnce(boom)
    await expect(store.setRead('sub1', true, NOW)).rejects.toBe(boom)
  })

  it('removes only the message record', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    await store.remove('sub1')
    expect(send).toHaveBeenCalledTimes(1)
    expect((send.mock.calls[0]?.[0] as DeleteCommand).input).toEqual({
      TableName: 'data',
      Key: { pk: 'MESSAGE#sub1', sk: 'MESSAGE' },
    })
  })
})
