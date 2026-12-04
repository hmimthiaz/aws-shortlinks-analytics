import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocSend } from '../functions/app/dynamo.js'
import { dynamoMessageStore } from '../functions/app/message-store.js'

const NOW = Date.parse('2026-12-03T10:00:00.000Z')

function ccf() {
  return new ConditionalCheckFailedException({ message: 'x', $metadata: {} })
}

function setup() {
  const send = vi.fn<DocSend>()
  return { send, store: dynamoMessageStore('data', send) }
}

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

  it('counts unread with a COUNT query using #read', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Count: 3 })
    expect(await store.countUnread(NOW)).toBe(3)
    expect(query(send)).toMatchObject({
      IndexName: 'gsi1',
      Select: 'COUNT',
      FilterExpression: '(expiresAt > :now) AND (#read = :unread)',
      ExpressionAttributeNames: { '#read': 'read' },
      ExpressionAttributeValues: { ':pk': 'MESSAGES', ':now': NOW, ':unread': false },
    })
  })

  it('counts unread messages older than the newest hundred', async () => {
    const { send, store } = setup()
    const messages = Array.from({ length: 150 }, (_, i) => ({ read: i < 120 }))
    const PAGE = 60
    send.mockImplementation((command) => {
      const input = (command as QueryCommand).input
      const start = Number(input.ExclusiveStartKey?.at ?? 0)
      const end = Math.min(start + (input.Limit ?? PAGE), messages.length)
      const count = messages.slice(start, end).filter((m) => !m.read).length
      return Promise.resolve(
        end < messages.length ? { Count: count, LastEvaluatedKey: { at: end } } : { Count: count },
      )
    })
    expect(await store.countUnread(NOW)).toBe(30)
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
