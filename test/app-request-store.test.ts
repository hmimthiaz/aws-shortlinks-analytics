import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import {
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocSend } from '../functions/app/dynamo.js'
import {
  dynamoRequestStore,
  requestSearchFields,
  type RequestItem,
} from '../functions/app/request-store.js'

const NOW = Date.parse('2026-12-03T10:00:00.000Z')
const DAY = 86_400_000
const request: RequestItem = {
  googleSub: '111',
  email: 'A@x.test',
  emailNorm: 'a@x.test',
  reason: 'Friend of Sam',
  state: 'pending',
  createdAt: '2026-12-03T09:00:00.000Z',
  expiresAt: NOW + 14 * DAY,
  ttl: Math.ceil((NOW + 14 * DAY) / 1000),
}

function setup() {
  const send = vi.fn<DocSend>()
  return { send, store: dynamoRequestStore('data', send) }
}

describe('request store', () => {
  it('gets a request consistently without key attributes', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({
      Item: {
        pk: 'REQUEST#111',
        sk: 'REQUEST',
        gsi1pk: 'REQUESTS#pending',
        gsi1sk: 'x',
        ...request,
      },
    })
    expect(await store.get('111')).toEqual(request)
    const command = send.mock.calls[0]![0] as GetCommand
    expect(command.input).toMatchObject({
      Key: { pk: 'REQUEST#111', sk: 'REQUEST' },
      ConsistentRead: true,
    })
  })

  it('puts with the overwrite-expired condition and index keys', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    expect(await store.put(request, NOW)).toBe(true)
    const command = send.mock.calls[0]![0] as PutCommand
    expect(command.input).toMatchObject({
      Item: {
        pk: 'REQUEST#111',
        sk: 'REQUEST',
        gsi1pk: 'REQUESTS#pending',
        gsi1sk: '2026-12-03T09:00:00.000Z#111',
        ...request,
        search: 'a@x.test 111 friend of sam',
      },
      ConditionExpression: 'attribute_not_exists(pk) OR expiresAt <= :now',
      ExpressionAttributeValues: { ':now': NOW },
    })
  })

  it('adds the name search from a named request and strips both on read', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    await store.put({ ...request, name: 'Ann Lee' }, NOW)
    expect((send.mock.calls[0]![0] as PutCommand).input.Item).toMatchObject({
      search: 'a@x.test 111 friend of sam',
      nameSearch: 'ann lee',
    })
    expect(requestSearchFields({ ...request, name: 'Ann Lee' }).nameSearch).toBe('ann lee')
    send.mockResolvedValueOnce({
      Item: { pk: 'REQUEST#111', sk: 'REQUEST', ...request, search: 'x', nameSearch: 'y' },
    })
    expect(await store.get('111')).toEqual(request)
  })

  it('answers false on a put conflict and rethrows other errors', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(
      new ConditionalCheckFailedException({ message: 'no', $metadata: {} }),
    )
    expect(await store.put(request, NOW)).toBe(false)
    send.mockRejectedValueOnce(new Error('boom'))
    await expect(store.put(request, NOW)).rejects.toThrow('boom')
  })

  it('lists pending requests newest first without the expired ones', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [{ pk: 'a', ...request }] })
    expect(await store.listByState('pending', undefined, { now: NOW })).toEqual({
      requests: [request],
    })
    const command = send.mock.calls[0]![0] as QueryCommand
    expect(command.input).toMatchObject({
      IndexName: 'gsi1',
      FilterExpression: '(expiresAt > :now)',
      ExpressionAttributeValues: { ':pk': 'REQUESTS#pending', ':now': NOW },
      ScanIndexForward: false,
      Limit: 100,
    })
    expect(command.input).not.toHaveProperty('ExpressionAttributeNames')
  })

  it('lists rejected requests whatever their cooldown end', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    await store.listByState('rejected', undefined, { now: NOW })
    const command = send.mock.calls[0]![0] as QueryCommand
    expect(command.input).not.toHaveProperty('FilterExpression')
    expect(command.input.ExpressionAttributeValues).toEqual({ ':pk': 'REQUESTS#rejected' })
    expect(command.input.Limit).toBe(25)
  })

  it('searches a state through the batch query with the name filter', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [{ pk: 'a', ...request }] })
    expect(await store.listByState('pending', undefined, { q: 'ab', now: NOW })).toEqual({
      requests: [request],
    })
    const command = send.mock.calls[0]![0] as QueryCommand
    expect(command.input).toMatchObject({
      FilterExpression:
        '(expiresAt > :now) AND ((contains(#search, :q) OR contains(nameSearch, :q)))',
      ExpressionAttributeNames: { '#search': 'search' },
      ExpressionAttributeValues: { ':pk': 'REQUESTS#pending', ':now': NOW, ':q': 'ab' },
      Limit: 100,
    })
  })

  it('counts pending requests that have not expired', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Count: 3 })
    expect(await store.countByState('pending', NOW)).toBe(3)
    const command = send.mock.calls[0]![0] as QueryCommand
    expect(command.input).toMatchObject({
      Select: 'COUNT',
      FilterExpression: 'expiresAt > :now',
      ExpressionAttributeValues: { ':pk': 'REQUESTS#pending', ':now': NOW },
    })
  })

  it('counts rejected requests without a time filter', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Count: 4 })
    expect(await store.countByState('rejected', NOW)).toBe(4)
    const command = send.mock.calls[0]![0] as QueryCommand
    expect(command.input).toMatchObject({
      Select: 'COUNT',
      ExpressionAttributeValues: { ':pk': 'REQUESTS#rejected' },
    })
    expect(command.input).not.toHaveProperty('FilterExpression')
  })

  it('reads an address item consistently', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { pk: 'ADDR#d', sk: 'ADDR', memoryUntil: 5 } })
    expect(await store.getAddr('d')).toEqual({ memoryUntil: 5 })
    const command = send.mock.calls[0]![0] as GetCommand
    expect(command.input).toMatchObject({ Key: { pk: 'ADDR#d', sk: 'ADDR' }, ConsistentRead: true })
  })

  it('builds the five approve items on the expected createdAt', () => {
    const { store } = setup()
    const items = store.approveItems(request, '2026-12-03T08:00:00.000Z', 'dig', NOW)
    expect(items).toHaveLength(5)
    expect(items[1]!.Put?.Item).toMatchObject({ addr: 'dig' })
    expect(items[4]!.Update).toEqual({
      TableName: 'data',
      Key: { pk: 'ADDR#dig', sk: 'ADDR' },
      UpdateExpression:
        'SET memberSub = :sub REMOVE #ttl, liveInvite, liveInviteUntil, memoryUntil',
      ConditionExpression: 'attribute_not_exists(memberSub) OR memberSub = :sub',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':sub': '111' },
    })
    expect(items[0]).toEqual({
      Delete: {
        TableName: 'data',
        Key: { pk: 'REQUEST#111', sk: 'REQUEST' },
        ConditionExpression: '#st = :pending AND expiresAt > :now AND createdAt = :created',
        ExpressionAttributeNames: { '#st': 'state' },
        ExpressionAttributeValues: {
          ':pending': 'pending',
          ':now': NOW,
          ':created': '2026-12-03T08:00:00.000Z',
        },
      },
    })
    expect(items[1]!.Put).toMatchObject({
      Item: {
        pk: 'MEMBER#111',
        sk: 'PROFILE',
        status: 'active',
        via: 'request',
        joinedAt: '2026-12-03T10:00:00.000Z',
      },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(items[2]!.ConditionCheck).toEqual({
      TableName: 'data',
      Key: { pk: 'BLOCK#SUB#111', sk: 'BLOCK' },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(items[3]!.ConditionCheck).toEqual({
      TableName: 'data',
      Key: { pk: 'BLOCK#EMAIL#a@x.test', sk: 'BLOCK' },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
  })

  it('builds the two reject items with the longest address ttl', () => {
    const { store } = setup()
    const until = NOW + 30 * DAY
    const items = store.rejectItems(
      request,
      '2026-12-03T08:00:00.000Z',
      'dig',
      { memoryUntil: NOW + 90 * DAY },
      until,
      NOW,
    )
    expect(items[0]!.Update).toMatchObject({
      Key: { pk: 'REQUEST#111', sk: 'REQUEST' },
      UpdateExpression:
        'SET #st = :rejected, decidedAt = :nowIso, expiresAt = :until, #ttl = :ttl, gsi1pk = :gpk',
      ConditionExpression: '#st = :pending AND expiresAt > :now AND createdAt = :created',
      ExpressionAttributeValues: {
        ':rejected': 'rejected',
        ':pending': 'pending',
        ':now': NOW,
        ':created': '2026-12-03T08:00:00.000Z',
        ':until': until,
        ':ttl': Math.ceil(until / 1000),
        ':gpk': 'REQUESTS#rejected',
      },
    })
    expect(items[1]!.Update).toEqual({
      TableName: 'data',
      Key: { pk: 'ADDR#dig', sk: 'ADDR' },
      UpdateExpression: 'SET rejectedUntil = :until, #ttl = :ttl',
      ConditionExpression:
        'memoryUntil = :memoryUntil AND attribute_not_exists(liveInviteUntil) AND attribute_not_exists(memberSub)',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: {
        ':until': until,
        ':ttl': Math.ceil((NOW + 90 * DAY) / 1000),
        ':memoryUntil': NOW + 90 * DAY,
      },
    })
  })

  it('conditions the address update on both read values', () => {
    const { store } = setup()
    const until = NOW + 30 * DAY
    const addr = { liveInviteUntil: NOW + 7 * DAY }
    const items = store.rejectItems(request, request.createdAt, 'dig', addr, until, NOW)
    expect(items[1]!.Update).toMatchObject({
      ConditionExpression:
        'attribute_not_exists(memoryUntil) AND liveInviteUntil = :liveInviteUntil AND attribute_not_exists(memberSub)',
      ExpressionAttributeValues: { ':liveInviteUntil': NOW + 7 * DAY },
    })
    const none = store.rejectItems(request, request.createdAt, 'dig', undefined, until, NOW)
    expect(none[1]!.Update).toMatchObject({
      ConditionExpression:
        'attribute_not_exists(memoryUntil) AND attribute_not_exists(liveInviteUntil) AND attribute_not_exists(memberSub)',
    })
  })

  it('sends items as one transaction', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    await store.transact(store.approveItems(request, request.createdAt, 'dig', NOW))
    const command = send.mock.calls[0]![0] as TransactWriteCommand
    expect(command.input.TransactItems).toHaveLength(5)
  })
})

describe('request profile', () => {
  it("copies the request's name and picture onto the new member", () => {
    const { store } = setup()
    const items = store.approveItems(
      {
        ...request,
        name: 'Ann Lee',
        picture: 'https://lh3.googleusercontent.com/a',
        profileAt: 1700,
      },
      request.createdAt,
      'dig',
      NOW,
    )
    expect(items[1]!.Put?.Item).toMatchObject({
      name: 'Ann Lee',
      picture: 'https://lh3.googleusercontent.com/a',
      profileAt: 1700,
    })
  })

  it('keeps the profile from the latest sign-in on a request', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    await store.updateProfile('111', { name: 'Ann Lee' }, 1700)
    const command = send.mock.calls[0]![0] as UpdateCommand
    expect(command).toBeInstanceOf(UpdateCommand)
    expect(command.input).toMatchObject({
      Key: { pk: 'REQUEST#111', sk: 'REQUEST' },
      ConditionExpression:
        'attribute_exists(pk) AND (attribute_not_exists(profileAt) OR profileAt < :t)',
    })
  })

  it('ignores a sign-in with no request', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(
      new ConditionalCheckFailedException({ message: 'no', $metadata: {} }),
    )
    await expect(store.updateProfile('111', {}, 1)).resolves.toBeUndefined()
  })
})
