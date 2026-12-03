import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DocCommand, DocOutput, DocSend } from '../functions/app/dynamo.js'
import {
  dynamoInviteStore,
  inviteSearchFields,
  type InviteItem,
} from '../functions/app/invite-store.js'
import { settingsFromConfig, type RuntimeSettings } from '../src/shared/settings.js'

const config = loadConfig('test/fixtures/deploy.json')
const base = settingsFromConfig(config, { app: `app.${config.domain}` })
const settings: RuntimeSettings = {
  ...base,
  limits: { ...base.limits, openInvitesPerMember: 5, inviteExpiryDays: 3, inviteMemoryDays: 90 },
}
const NOW = Date.parse('2026-12-03T10:00:00.000Z')
const DAY = 86_400_000
const EXP = NOW + 3 * DAY
const MEM = EXP + 90 * DAY

const MEMBER_INPUT = {
  inviterSub: '111',
  isAdmin: false,
  slots: 5,
  inviteId: 'inv1',
  emailNorm: 'b@x.test',
  sentTo: 'B@x.test',
  addr: 'digest1',
  now: NOW,
}

const openInvite: InviteItem = {
  inviteId: 'inv1',
  inviterSub: '111',
  email: 'b@x.test',
  addr: 'digest1',
  slot: '01',
  sentAt: new Date(NOW - DAY).toISOString(),
  expiresAt: NOW + 2 * DAY,
  state: 'open',
  ttl: Math.ceil((NOW + 2 * DAY) / 1000) + 30 * 86_400,
}

function setup() {
  const send = vi.fn<DocSend>()
  return { send, store: dynamoInviteStore('data', send, settings) }
}

function cancelled(codes: string[]) {
  return new TransactionCanceledException({
    message: 'x',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  })
}

function failedAt(index: number, length = 5) {
  return cancelled(
    Array.from({ length }, (_, i) => (i === index ? 'ConditionalCheckFailed' : 'None')),
  )
}

function slot(n: string, expiresAt?: number) {
  return {
    pk: 'MEMBER#111',
    sk: `SLOT#${n}`,
    ...(expiresAt === undefined ? {} : { inviteId: `x${n}`, expiresAt }),
  }
}

function commands(send: ReturnType<typeof setup>['send']): DocCommand[] {
  return send.mock.calls.map((call) => call[0])
}

function transactItems(command: DocCommand) {
  expect(command).toBeInstanceOf(TransactWriteCommand)
  return (command as TransactWriteCommand).input.TransactItems!
}

describe('invite search fields', () => {
  it('lowercases the address as typed, preferring sentTo', () => {
    expect(
      inviteSearchFields({ sentTo: 'Promo.Team1@Gmail.com', email: 'promo.team1@gmail.com' }),
    ).toEqual({ search: 'promo.team1@gmail.com' })
  })

  it('falls back to email when there is no sentTo', () => {
    expect(inviteSearchFields({ email: 'a@x.test' })).toEqual({ search: 'a@x.test' })
  })
})

describe('invite store: member send', () => {
  it('claims the first free slot with the five items in order', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [slot('00', NOW + DAY), slot('01', NOW - 1)] })
    send.mockResolvedValueOnce({})
    const result = await store.send(MEMBER_INPUT)
    expect(result).toEqual({
      ok: true,
      invite: {
        inviteId: 'inv1',
        inviterSub: '111',
        email: 'b@x.test',
        sentTo: 'B@x.test',
        addr: 'digest1',
        slot: '01',
        sentAt: '2026-12-03T10:00:00.000Z',
        expiresAt: EXP,
        state: 'open',
        ttl: Math.ceil(EXP / 1000) + 30 * 86_400,
      },
    })
    const query = commands(send)[0] as QueryCommand
    expect(query).toBeInstanceOf(QueryCommand)
    expect(query.input).toMatchObject({
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :slot)',
      ExpressionAttributeValues: { ':pk': 'MEMBER#111', ':slot': 'SLOT#' },
      ConsistentRead: true,
    })
    const items = transactItems(commands(send)[1]!)
    expect(items).toHaveLength(5)
    expect(items[0]!.Update).toMatchObject({
      Key: { pk: 'MEMBER#111', sk: 'SLOT#01' },
      UpdateExpression: 'SET inviteId = :id, expiresAt = :exp',
      ConditionExpression: 'attribute_not_exists(inviteId) OR expiresAt <= :now',
      ExpressionAttributeValues: { ':id': 'inv1', ':exp': EXP, ':now': NOW },
    })
    expect(items[1]!.Update).toMatchObject({
      Key: { pk: 'ADDR#digest1', sk: 'ADDR' },
      UpdateExpression:
        'SET liveInvite = :id, liveInviteUntil = :exp, #ttl = :ttl, memoryUntil = :mem',
      ConditionExpression:
        '(attribute_not_exists(memoryUntil) OR memoryUntil <= :now) AND ' +
        '(attribute_not_exists(rejectedUntil) OR rejectedUntil <= :now) AND ' +
        '(attribute_not_exists(liveInvite) OR liveInviteUntil <= :now) AND ' +
        'attribute_not_exists(memberSub)',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: {
        ':id': 'inv1',
        ':exp': EXP,
        ':ttl': Math.ceil(MEM / 1000),
        ':now': NOW,
        ':mem': MEM,
      },
    })
    expect(items[2]!.Put).toMatchObject({
      Item: {
        pk: 'INVITE#inv1',
        sk: 'INVITE',
        gsi1pk: 'INVITER#111',
        gsi1sk: '2026-12-03T10:00:00.000Z#inv1',
        state: 'open',
        slot: '01',
        search: 'b@x.test',
      },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(items[3]!.ConditionCheck).toMatchObject({
      Key: { pk: 'BLOCK#EMAIL#b@x.test', sk: 'BLOCK' },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(items[4]!.ConditionCheck).toMatchObject({
      Key: { pk: 'MEMBER#111', sk: 'PROFILE' },
      ConditionExpression: '#s = :active AND attribute_not_exists(invitesOff)',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':active': 'active' },
    })
  })

  it('returns no_slot without a transaction when every slot is busy', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({
      Items: ['00', '01', '02', '03', '04'].map((n) => slot(n, NOW + DAY)),
    })
    expect(await store.send(MEMBER_INPUT)).toEqual({ ok: false, reason: 'no_slot' })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('re-reads the slots once after a slot conflict', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    send.mockRejectedValueOnce(failedAt(0))
    send.mockResolvedValueOnce({ Items: [slot('00', NOW + DAY), slot('01', NOW + DAY)] })
    send.mockResolvedValueOnce({})
    const result = await store.send(MEMBER_INPUT)
    expect(result).toMatchObject({ ok: true, invite: { slot: '02' } })
    const items = transactItems(commands(send)[3]!)
    expect(items[0]!.Update!.Key).toEqual({ pk: 'MEMBER#111', sk: 'SLOT#02' })
  })

  it('returns no_slot after two slot conflicts', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    send.mockRejectedValueOnce(failedAt(0))
    send.mockResolvedValueOnce({ Items: [] })
    send.mockRejectedValueOnce(failedAt(0))
    expect(await store.send(MEMBER_INPUT)).toEqual({ ok: false, reason: 'no_slot' })
    expect(send).toHaveBeenCalledTimes(4)
  })

  it.each([
    [1, 'address_refused'],
    [3, 'blocked'],
    [4, 'inviter_not_allowed'],
  ])('maps a cancellation at %i to %s', async (index, reason) => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    send.mockRejectedValueOnce(failedAt(index))
    send.mockResolvedValueOnce({ Item: { memoryUntil: NOW + DAY } })
    expect(await store.send(MEMBER_INPUT)).toEqual({ ok: false, reason })
  })

  it('answers blocked when the block check and the address both fail', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    send.mockRejectedValueOnce(
      cancelled(['None', 'ConditionalCheckFailed', 'None', 'ConditionalCheckFailed', 'None']),
    )
    expect(await store.send(MEMBER_INPUT)).toEqual({ ok: false, reason: 'blocked' })
  })

  it('rethrows a cancellation at the invite put', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    const error = failedAt(2)
    send.mockRejectedValueOnce(error)
    await expect(store.send(MEMBER_INPUT)).rejects.toBe(error)
  })

  it('rethrows a cancellation without a condition failure', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    const error = cancelled(['TransactionConflict'])
    send.mockRejectedValueOnce(error)
    await expect(store.send(MEMBER_INPUT)).rejects.toBe(error)
  })
})

describe('invite store: admin send', () => {
  const ADMIN_INPUT = { ...MEMBER_INPUT, inviterSub: 'admin', isAdmin: true }

  it('claims the address over memory with three items and no slot', async () => {
    const { send, store } = setup()
    const memoryUntil = NOW + 10 * DAY
    send.mockResolvedValueOnce({ Item: { pk: 'ADDR#digest1', sk: 'ADDR', memoryUntil } })
    send.mockResolvedValueOnce({})
    const result = await store.send(ADMIN_INPUT)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.invite.slot).toBeUndefined()
    const get = commands(send)[0] as GetCommand
    expect(get.input).toMatchObject({
      Key: { pk: 'ADDR#digest1', sk: 'ADDR' },
      ConsistentRead: true,
    })
    const items = transactItems(commands(send)[1]!)
    expect(items).toHaveLength(3)
    expect(items[0]!.Update).toMatchObject({
      Key: { pk: 'ADDR#digest1', sk: 'ADDR' },
      ConditionExpression:
        '(attribute_not_exists(liveInvite) OR liveInviteUntil <= :now) AND attribute_not_exists(memberSub)',
      ExpressionAttributeValues: { ':ttl': Math.ceil(memoryUntil / 1000), ':exp': EXP },
    })
    expect(items[0]!.Update!.UpdateExpression).toBe(
      'SET liveInvite = :id, liveInviteUntil = :exp, #ttl = :ttl',
    )
    expect(items[0]!.Update!.ExpressionAttributeValues).not.toHaveProperty(':mem')
    expect(items[1]!.Put!.Item).not.toHaveProperty('slot')
    expect(items[1]!.Put!.Item).toMatchObject({ search: 'b@x.test' })
    expect(items[2]!.ConditionCheck!.Key).toEqual({ pk: 'BLOCK#EMAIL#b@x.test', sk: 'BLOCK' })
  })

  it('leaves an unexpired claim alone', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { liveInvite: 'other', liveInviteUntil: NOW + 1 } })
    send.mockResolvedValueOnce({})
    expect((await store.send(ADMIN_INPUT)).ok).toBe(true)
    const items = transactItems(commands(send)[1]!)
    expect(items).toHaveLength(3)
    expect(items[0]!.Put).toBeDefined()
    expect(items[1]!.ConditionCheck!.Key).toEqual({ pk: 'BLOCK#EMAIL#b@x.test', sk: 'BLOCK' })
    expect(items[2]!.ConditionCheck).toEqual({
      TableName: 'data',
      Key: { pk: 'ADDR#digest1', sk: 'ADDR' },
      ConditionExpression: 'attribute_not_exists(memberSub)',
    })
  })

  it('maps by role: block is blocked, invite rethrows', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { liveInvite: 'other', liveInviteUntil: NOW + 1 } })
    send.mockRejectedValueOnce(failedAt(1, 3))
    expect(await store.send(ADMIN_INPUT)).toEqual({ ok: false, reason: 'blocked' })

    send.mockResolvedValueOnce({})
    const error = failedAt(1, 3)
    send.mockRejectedValueOnce(error)
    await expect(store.send(ADMIN_INPUT)).rejects.toBe(error)
  })
})

describe('invite store: close', () => {
  it('returns not_found without a transaction', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    expect(await store.close('inv1', NOW)).toEqual({ ok: false, reason: 'not_found' })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('cancels, frees the slot and remembers the address', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { pk: 'INVITE#inv1', sk: 'INVITE', ...openInvite } })
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({
      Item: { liveInvite: 'inv1', liveInviteUntil: openInvite.expiresAt },
    })
    send.mockResolvedValueOnce({})
    expect(await store.close('inv1', NOW)).toEqual({ ok: true })
    const [getInvite, transact, getAddr, update] = commands(send)
    expect((getInvite as GetCommand).input.ConsistentRead).toBe(true)
    const items = transactItems(transact!)
    expect(items).toHaveLength(2)
    expect(items[0]!.Update).toMatchObject({
      Key: { pk: 'INVITE#inv1', sk: 'INVITE' },
      UpdateExpression: 'SET #st = :to REMOVE email, sentTo, #search',
      ConditionExpression: '#st = :open',
      ExpressionAttributeNames: { '#st': 'state', '#search': 'search' },
      ExpressionAttributeValues: { ':to': 'cancelled', ':open': 'open' },
    })
    expect(items[1]!.Update).toMatchObject({
      Key: { pk: 'MEMBER#111', sk: 'SLOT#01' },
      UpdateExpression: 'REMOVE inviteId, expiresAt',
      ConditionExpression: 'inviteId = :id',
      ExpressionAttributeValues: { ':id': 'inv1' },
    })
    expect((getAddr as GetCommand).input).toMatchObject({
      Key: { pk: 'ADDR#digest1', sk: 'ADDR' },
      ConsistentRead: true,
    })
    expect(update).toBeInstanceOf(UpdateCommand)
    expect((update as UpdateCommand).input).toMatchObject({
      Key: { pk: 'ADDR#digest1', sk: 'ADDR' },
      UpdateExpression: 'SET memoryUntil = :mem, #ttl = :ttl REMOVE liveInvite, liveInviteUntil',
      ConditionExpression:
        'liveInvite = :id AND attribute_not_exists(memberSub) AND attribute_not_exists(rejectedUntil)',
      ExpressionAttributeValues: {
        ':id': 'inv1',
        ':mem': NOW + 90 * DAY,
        ':ttl': Math.ceil((NOW + 90 * DAY) / 1000),
      },
    })
  })

  it('keeps a later rejection in the address ttl', async () => {
    const { send, store } = setup()
    const rejectedUntil = NOW + 200 * DAY
    send.mockResolvedValueOnce({ Item: { ...openInvite } })
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({ Item: { liveInvite: 'inv1', rejectedUntil } })
    send.mockResolvedValueOnce({})
    await store.close('inv1', NOW)
    const update = commands(send)[3] as UpdateCommand
    expect(update.input.ConditionExpression).toBe(
      'liveInvite = :id AND attribute_not_exists(memberSub) AND rejectedUntil = :rej',
    )
    expect(update.input.ExpressionAttributeValues).toMatchObject({
      ':rej': rejectedUntil,
      ':ttl': Math.ceil(rejectedUntil / 1000),
    })
  })

  it('never shortens memory the address already holds', async () => {
    const { send, store } = setup()
    const memoryUntil = openInvite.expiresAt + 90 * DAY
    send.mockResolvedValueOnce({ Item: { ...openInvite } })
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({ Item: { liveInvite: 'inv1', memoryUntil } })
    send.mockResolvedValueOnce({})
    await store.close('inv1', NOW)
    const update = commands(send)[3] as UpdateCommand
    expect(update.input.ExpressionAttributeValues).toMatchObject({
      ':mem': memoryUntil,
      ':ttl': Math.ceil(memoryUntil / 1000),
    })
  })

  it('re-reads once after a lost race and keeps a rejection written meanwhile', async () => {
    const { send, store } = setup()
    const rejectedUntil = NOW + 200 * DAY
    send.mockResolvedValueOnce({ Item: { ...openInvite } })
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({ Item: { liveInvite: 'inv1' } })
    send.mockRejectedValueOnce(new ConditionalCheckFailedException({ message: 'x', $metadata: {} }))
    send.mockResolvedValueOnce({ Item: { liveInvite: 'inv1', rejectedUntil } })
    send.mockResolvedValueOnce({})
    expect(await store.close('inv1', NOW)).toEqual({ ok: true })
    expect(send).toHaveBeenCalledTimes(6)
    const retry = commands(send)[5] as UpdateCommand
    expect(retry.input.ConditionExpression).toBe(
      'liveInvite = :id AND attribute_not_exists(memberSub) AND rejectedUntil = :rej',
    )
    expect(retry.input.ExpressionAttributeValues![':ttl']).toBe(Math.ceil(rejectedUntil / 1000))
  })

  it('skips the slot once the invite is past its expiry', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { ...openInvite, expiresAt: NOW - 1 } })
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({})
    expect(await store.close('inv1', NOW)).toEqual({ ok: true })
    expect(transactItems(commands(send)[1]!)).toHaveLength(1)
  })

  it('returns not_open without touching the address', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { ...openInvite } })
    send.mockRejectedValueOnce(failedAt(0, 2))
    expect(await store.close('inv1', NOW)).toEqual({ ok: false, reason: 'not_open' })
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('rethrows a slot cancellation', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { ...openInvite } })
    const error = failedAt(1, 2)
    send.mockRejectedValueOnce(error)
    await expect(store.close('inv1', NOW)).rejects.toBe(error)
  })

  it('does not release an address another invite owns', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { ...openInvite } })
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({ Item: { liveInvite: 'other' } })
    expect(await store.close('inv1', NOW)).toEqual({ ok: true })
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('stops when the address moved to another invite after a lost race', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { ...openInvite } })
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({ Item: { liveInvite: 'inv1' } })
    send.mockRejectedValueOnce(new ConditionalCheckFailedException({ message: 'x', $metadata: {} }))
    send.mockResolvedValueOnce({ Item: { liveInvite: 'other' } })
    expect(await store.close('inv1', NOW)).toEqual({ ok: true })
    expect(send).toHaveBeenCalledTimes(5)
  })
})

describe('invite store: expire and withdraw', () => {
  it('expires with one item and remembers the address', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { ...openInvite, expiresAt: NOW - 1 } })
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({ Item: { liveInvite: 'inv1' } })
    send.mockResolvedValueOnce({})
    expect(await store.expire('inv1', NOW)).toEqual({ ok: true })
    const items = transactItems(commands(send)[1]!)
    expect(items).toHaveLength(1)
    expect(items[0]!.Update).toMatchObject({
      UpdateExpression: 'SET #st = :to REMOVE email, sentTo, #search',
      ConditionExpression: '#st = :open AND expiresAt <= :now',
      ExpressionAttributeNames: { '#st': 'state', '#search': 'search' },
      ExpressionAttributeValues: { ':to': 'expired', ':open': 'open', ':now': NOW },
    })
    const update = commands(send)[3] as UpdateCommand
    expect(update.input.ExpressionAttributeValues).toMatchObject({ ':mem': NOW - 1 + 90 * DAY })
  })

  it('returns not_open when the expiry condition fails', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { ...openInvite } })
    send.mockRejectedValueOnce(failedAt(0, 1))
    expect(await store.expire('inv1', NOW)).toEqual({ ok: false, reason: 'not_open' })
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('withdraws: deletes, frees the slot and releases the claim and its memory', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { ...openInvite } })
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({ Item: { liveInvite: 'inv1' } })
    send.mockResolvedValueOnce({})
    await store.withdraw('inv1')
    const items = transactItems(commands(send)[1]!)
    expect(items).toHaveLength(2)
    expect(items[0]!.Delete).toMatchObject({
      Key: { pk: 'INVITE#inv1', sk: 'INVITE' },
      ConditionExpression: '#st = :open',
    })
    expect(items[1]!.Update!.Key).toEqual({ pk: 'MEMBER#111', sk: 'SLOT#01' })
    const update = commands(send)[3] as UpdateCommand
    expect(update.input.UpdateExpression).toBe('REMOVE liveInvite, liveInviteUntil, memoryUntil')
    expect(update.input.ExpressionAttributeNames).toBeUndefined()
    expect(update.input.ExpressionAttributeValues).toEqual({ ':id': 'inv1' })
  })

  it('withdraws an admin invite without touching memory it did not write', async () => {
    const { send, store } = setup()
    const adminInvite: InviteItem = { ...openInvite, inviterSub: 'admin-sub' }
    delete (adminInvite as { slot?: string }).slot
    send.mockResolvedValueOnce({ Item: { ...adminInvite } })
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({ Item: { liveInvite: 'inv1', memoryUntil: NOW + DAY } })
    send.mockResolvedValueOnce({})
    await store.withdraw('inv1')
    expect(transactItems(commands(send)[1]!)).toHaveLength(1)
    const update = commands(send)[3] as UpdateCommand
    expect(update.input.UpdateExpression).toBe('REMOVE liveInvite, liveInviteUntil')
  })
})

describe('invite store: reads', () => {
  it('counts pending and available slots', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [slot('00', NOW + DAY), slot('01', NOW - 1)] })
    expect(await store.counts('111', 6, NOW)).toEqual({ pending: 1, available: 5 })
  })

  it('lists by inviter newest first', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({
      Items: [
        {
          pk: 'INVITE#inv1',
          sk: 'INVITE',
          gsi1pk: 'g',
          gsi1sk: 's',
          search: 'b@x.test',
          ...openInvite,
        },
      ],
    })
    expect(await store.listByInviter('111')).toEqual({ invites: [openInvite] })
    const query = commands(send)[0] as QueryCommand
    expect(query.input).toMatchObject({
      IndexName: 'gsi1',
      ExpressionAttributeValues: { ':pk': 'INVITER#111' },
      ScanIndexForward: false,
    })
    expect(query.input.FilterExpression).toBeUndefined()
  })

  it.each([
    ['waiting', '(#st = :open AND expiresAt > :now)', { ':open': 'open', ':now': NOW }],
    ['accepted', '(#st = :accepted)', { ':accepted': 'accepted' }],
    [
      'expired',
      '(#st = :expired OR (#st = :open AND expiresAt <= :now))',
      { ':expired': 'expired', ':open': 'open', ':now': NOW },
    ],
  ] as const)('filters %s invites by state against now', async (state, expression, values) => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    await store.listByInviter('111', undefined, { state, now: NOW })
    const query = commands(send)[0] as QueryCommand
    expect(query.input).toMatchObject({
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk',
      FilterExpression: expression,
      ExpressionAttributeNames: { '#st': 'state' },
      ExpressionAttributeValues: { ':pk': 'INVITER#111', ...values },
      ScanIndexForward: false,
      Limit: 100,
    })
  })

  it('searches invites and returns a batch cursor from the last kept item', async () => {
    const { send, store } = setup()
    const items = Array.from({ length: 30 }, (_, i) => ({
      pk: `INVITE#i${i}`,
      sk: 'INVITE',
      gsi1pk: 'INVITER#111',
      gsi1sk: `s${i}`,
      search: 'b@x.test',
      ...openInvite,
      inviteId: `i${i}`,
    }))
    send.mockResolvedValueOnce({ Items: items })
    const start = { pk: 'INVITE#x', sk: 'INVITE', gsi1pk: 'INVITER#111', gsi1sk: 'x' }
    const page = await store.listByInviter('111', start, { q: 'b@x', now: NOW })
    expect(page.invites).toHaveLength(25)
    expect(page.invites[0]).toEqual({ ...openInvite, inviteId: 'i0' })
    expect(page.nextKey).toEqual({
      pk: 'INVITE#i24',
      sk: 'INVITE',
      gsi1pk: 'INVITER#111',
      gsi1sk: 's24',
    })
    const query = commands(send)[0] as QueryCommand
    expect(query.input).toMatchObject({
      FilterExpression: '(contains(#search, :q))',
      ExpressionAttributeNames: { '#search': 'search' },
      ExpressionAttributeValues: { ':pk': 'INVITER#111', ':q': 'b@x' },
      ExclusiveStartKey: start,
    })
  })

  it('sends no filter or attribute names when the options set none', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    await store.listByInviter('111', undefined, { now: NOW })
    const query = commands(send)[0] as QueryCommand
    expect(query.input.FilterExpression).toBeUndefined()
    expect(query.input.ExpressionAttributeNames).toBeUndefined()
  })
})

describe('invite store: accept', () => {
  const memberInvite: InviteItem = { ...openInvite, slot: '02' }
  const adminInvite: InviteItem = { ...openInvite, inviterSub: 'admin-sub' }
  delete (adminInvite as { slot?: string }).slot
  const joiner = { googleSub: '777', email: 'B@x.test', emailNorm: 'b@x.test' }

  it('writes the eight items in order for a member invite', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({ Item: {} })
    expect(await store.accept(memberInvite, joiner, NOW, true)).toEqual({ ok: true })
    const items = transactItems(commands(send)[0]!)
    expect(items).toHaveLength(8)
    expect(items[0]!.Update).toMatchObject({
      Key: { pk: 'INVITE#inv1', sk: 'INVITE' },
      UpdateExpression: 'SET #st = :accepted, acceptedBy = :sub REMOVE email, sentTo, #search',
      ConditionExpression: '#st = :open AND expiresAt > :now AND email = :email',
      ExpressionAttributeNames: { '#st': 'state', '#search': 'search' },
      ExpressionAttributeValues: {
        ':accepted': 'accepted',
        ':sub': '777',
        ':open': 'open',
        ':now': NOW,
        ':email': 'b@x.test',
      },
    })
    expect(items[1]!.Update).toMatchObject({
      Key: { pk: 'MEMBER#111', sk: 'SLOT#02' },
      UpdateExpression: 'REMOVE inviteId, expiresAt',
      ConditionExpression: 'inviteId = :id',
      ExpressionAttributeValues: { ':id': 'inv1' },
    })
    expect(items[2]!.Put).toMatchObject({
      Item: {
        pk: 'MEMBER#777',
        googleSub: '777',
        email: 'B@x.test',
        emailNorm: 'b@x.test',
        status: 'active',
        joinedAt: '2026-12-03T10:00:00.000Z',
        via: 'invite',
        invitedBy: '111',
        addr: 'digest1',
      },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(items[3]!.ConditionCheck).toMatchObject({
      Key: { pk: 'BLOCK#SUB#777', sk: 'BLOCK' },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(items[4]!.ConditionCheck).toMatchObject({
      Key: { pk: 'BLOCK#EMAIL#b@x.test', sk: 'BLOCK' },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(items[5]!.Delete).toEqual({
      TableName: 'data',
      Key: { pk: 'REQUEST#777', sk: 'REQUEST' },
    })
    expect(items[6]!.ConditionCheck).toMatchObject({
      Key: { pk: 'MEMBER#111', sk: 'PROFILE' },
      ConditionExpression: '#s = :active',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':active': 'active' },
    })
    expect(items[7]!.Update).toEqual({
      TableName: 'data',
      Key: { pk: 'ADDR#digest1', sk: 'ADDR' },
      UpdateExpression:
        'SET memberSub = :sub REMOVE #ttl, liveInvite, liveInviteUntil, memoryUntil',
      ConditionExpression:
        '(attribute_not_exists(memberSub) OR memberSub = :sub) AND ' +
        '(attribute_not_exists(rejectedUntil) OR rejectedUntil <= :now)',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':sub': '777', ':now': NOW },
    })
    expect(items.filter((item) => JSON.stringify(item).includes('ADDR#digest1'))).toHaveLength(1)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('maps a member invite cancellation by role, a rejected address included', async () => {
    const expected: [number, string][] = [
      [0, 'invite_invalid'],
      [1, 'invite_invalid'],
      [2, 'already_member'],
      [3, 'invite_invalid'],
      [4, 'invite_invalid'],
      [6, 'invite_invalid'],
      [7, 'invite_invalid'],
    ]
    for (const [index, reason] of expected) {
      const { send, store } = setup()
      send.mockRejectedValueOnce(failedAt(index, 8))
      expect(await store.accept(memberInvite, joiner, NOW, true)).toEqual({ ok: false, reason })
      expect(send).toHaveBeenCalledTimes(1)
    }
  })

  it('writes six items for an admin invite and maps the shifted member put', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(failedAt(1, 6))
    expect(await store.accept(adminInvite, joiner, NOW, false)).toEqual({
      ok: false,
      reason: 'already_member',
    })
    const items = transactItems(commands(send)[0]!)
    expect(items).toHaveLength(6)
    expect(items[1]!.Put).toBeDefined()
    expect(items.some((item) => item.ConditionCheck?.Key?.sk === 'PROFILE')).toBe(false)
    expect(items[5]!.Update).toMatchObject({
      Key: { pk: 'ADDR#digest1', sk: 'ADDR' },
      ConditionExpression: 'attribute_not_exists(memberSub) OR memberSub = :sub',
      ExpressionAttributeValues: { ':sub': '777' },
    })
  })

  it('rethrows a transaction conflict', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(cancelled(['TransactionConflict', 'None', 'None']))
    await expect(store.accept(memberInvite, joiner, NOW, true)).rejects.toBeInstanceOf(
      TransactionCanceledException,
    )
  })
})

describe('invite store: addresses that belong to a member', () => {
  const ADMIN_INPUT = { ...MEMBER_INPUT, inviterSub: 'admin', isAdmin: true }
  const marked = { Item: { pk: 'ADDR#digest1', sk: 'ADDR', memberSub: '777' } }
  const profile = (status: string) => ({ Item: { pk: 'MEMBER#777', sk: 'PROFILE', status } })

  function refusedSend(input: typeof MEMBER_INPUT, ...reads: DocOutput[]) {
    const ctx = setup()
    if (input.isAdmin) ctx.send.mockResolvedValueOnce({})
    else ctx.send.mockResolvedValueOnce({ Items: [] })
    ctx.send.mockRejectedValueOnce(input.isAdmin ? failedAt(0, 3) : failedAt(1))
    for (const read of reads) ctx.send.mockResolvedValueOnce(read)
    return ctx
  }

  it.each([
    ['member', MEMBER_INPUT],
    ['admin', ADMIN_INPUT],
  ])('refuses a %s invite to an active member', async (_who, input) => {
    const { store } = refusedSend(input, marked, profile('active'), {})
    expect(await store.send(input)).toEqual({ ok: false, reason: 'already_member' })
  })

  it('refuses an address whose member is deleted but can still restore', async () => {
    const { store } = refusedSend(MEMBER_INPUT, marked, profile('deleted'), {})
    expect(await store.send(MEMBER_INPUT)).toEqual({ ok: false, reason: 'already_member' })
  })

  it('never says a blocked member is a member', async () => {
    const blocked = refusedSend(MEMBER_INPUT, marked, profile('blocked'), {})
    expect(await blocked.store.send(MEMBER_INPUT)).toEqual({
      ok: false,
      reason: 'address_refused',
    })
    const deletedBlocked = refusedSend(MEMBER_INPUT, marked, profile('deleted'), {
      Item: { pk: 'BLOCK#SUB#777', sk: 'BLOCK' },
    })
    expect(await deletedBlocked.store.send(MEMBER_INPUT)).toEqual({
      ok: false,
      reason: 'address_refused',
    })
    const lookup = commands(deletedBlocked.send)[4] as GetCommand
    expect(lookup.input.Key).toEqual({ pk: 'BLOCK#SUB#777', sk: 'BLOCK' })
  })

  it('clears a mark left by a member who no longer exists, then sends once more', async () => {
    const { send, store } = refusedSend(MEMBER_INPUT, marked, {}, {}, { Items: [] }, {})
    expect((await store.send(MEMBER_INPUT)).ok).toBe(true)
    const cleanup = transactItems(commands(send)[4]!)
    expect(cleanup).toEqual([
      {
        ConditionCheck: {
          TableName: 'data',
          Key: { pk: 'MEMBER#777', sk: 'PROFILE' },
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      },
      {
        Update: {
          TableName: 'data',
          Key: { pk: 'ADDR#digest1', sk: 'ADDR' },
          UpdateExpression: 'REMOVE memberSub',
          ConditionExpression: 'memberSub = :sub',
          ExpressionAttributeValues: { ':sub': '777' },
        },
      },
    ])
    expect(send).toHaveBeenCalledTimes(7)
  })

  it('refuses rather than loop when the address is still refused after the cleanup', async () => {
    const { send, store } = refusedSend(MEMBER_INPUT, marked, {}, {}, { Items: [] })
    send.mockRejectedValueOnce(failedAt(1))
    send.mockResolvedValueOnce({ Item: { memoryUntil: NOW + DAY } })
    expect(await store.send(MEMBER_INPUT)).toEqual({ ok: false, reason: 'address_refused' })
  })

  it("leaves a member's mark alone when an older invite to the address expires", async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Item: { ...openInvite, expiresAt: NOW - 1 } })
    send.mockResolvedValueOnce({})
    send.mockResolvedValueOnce({ Item: { liveInvite: 'inv1', memberSub: '777' } })
    send.mockRejectedValueOnce(new ConditionalCheckFailedException({ message: 'x', $metadata: {} }))
    send.mockResolvedValueOnce({ Item: { memberSub: '777' } })
    expect(await store.expire('inv1', NOW)).toEqual({ ok: true })
    const release = commands(send)[3] as UpdateCommand
    expect(release.input.ConditionExpression).toContain('attribute_not_exists(memberSub)')
    expect(send).toHaveBeenCalledTimes(5)
  })
})
