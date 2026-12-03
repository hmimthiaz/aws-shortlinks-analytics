import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DocSend } from '../functions/app/dynamo.js'
import { dynamoQuota, type Reservation } from '../src/check/quota.js'
import { logNotify, type Notify } from '../src/shared/notify.js'

const TABLE = 'Data'
const NOW = Date.UTC(2026, 11, 3, 6)
const DATE = '2026-12-03'
const TTL = 1796536800
const LIMITS = {
  linkChecksPerDay: 3000,
  recheckChecksPerDay: 1000,
  linkChecksPerMemberPerDay: 150,
  checkLockSeconds: 30,
}
const SITE_KEY = { pk: `COUNT#${DATE}`, sk: 'CHECKS' }
const MEMBER_KEY = { pk: 'MEMBER#111', sk: `DAY#${DATE}` }
const LEASE_KEY = { pk: 'MEMBER#111', sk: 'LOCK#CHECK' }
const SUBJECT = 'Link checks: daily limit reached'

const conflict = () => new ConditionalCheckFailedException({ message: 'failed', $metadata: {} })

type Step = 'ok' | 'conflict'

function setup(steps: Step[] = [], notify: Notify = () => Promise.resolve()) {
  const queue = [...steps]
  const send = vi.fn<DocSend>(() =>
    queue.shift() === 'conflict' ? Promise.reject(conflict()) : Promise.resolve({}),
  )
  const notifyFn = vi.fn<Notify>(notify)
  const quota = dynamoQuota({
    tableName: TABLE,
    send,
    limits: LIMITS,
    timeZone: 'Asia/Dubai',
    now: () => NOW,
    notify: notifyFn,
    newToken: () => 'token-1',
  })
  const command = (call: number) => send.mock.calls[call]![0]
  const input = (call: number) => (command(call) as { input: unknown }).input
  return { quota, send, notify: notifyFn, command, input }
}

function reserveInput(
  key: object,
  name: '#calls' | '#checks',
  counter: string,
  n: number,
  max: number,
) {
  return {
    TableName: TABLE,
    Key: key,
    UpdateExpression: `ADD ${name} :n SET #ttl = if_not_exists(#ttl, :ttl)`,
    ConditionExpression: `attribute_not_exists(${name}) OR ${name} <= :max`,
    ExpressionAttributeNames: { [name]: counter, '#ttl': 'ttl' },
    ExpressionAttributeValues: { ':n': n, ':ttl': TTL, ':max': max },
  }
}

function refundInput(key: object, name: '#calls' | '#checks', counter: string, n: number) {
  return {
    TableName: TABLE,
    Key: key,
    UpdateExpression: `ADD ${name} :n`,
    ExpressionAttributeNames: { [name]: counter },
    ExpressionAttributeValues: { ':n': n },
  }
}

const ALERT_INPUT = {
  TableName: TABLE,
  Key: SITE_KEY,
  UpdateExpression: 'SET alertedAt = :now, #ttl = if_not_exists(#ttl, :ttl)',
  ConditionExpression: 'attribute_not_exists(alertedAt)',
  ExpressionAttributeNames: { '#ttl': 'ttl' },
  ExpressionAttributeValues: { ':now': NOW, ':ttl': TTL },
}

const MEMBER_RESERVATION: Reservation = { date: DATE, pool: 'member', googleSub: '111', calls: 6 }

afterEach(() => vi.restoreAllMocks())

describe('dynamoQuota.reserve', () => {
  it('reserves member calls on the site and member day counters', async () => {
    const { quota, send, command, input } = setup()
    const result = await quota.reserve({ pool: 'member', googleSub: '111', calls: 6 })
    expect(result).toEqual({ ok: true, reservation: MEMBER_RESERVATION })
    expect(send).toHaveBeenCalledTimes(2)
    expect(command(0)).toBeInstanceOf(UpdateCommand)
    expect(input(0)).toEqual(reserveInput(SITE_KEY, '#calls', 'memberCalls', 6, 1994))
    expect(input(1)).toEqual(reserveInput(MEMBER_KEY, '#checks', 'checks', 6, 144))
  })

  it('reserves recheck calls on the site counter only', async () => {
    const { quota, send, input } = setup()
    const result = await quota.reserve({ pool: 'recheck', calls: 6 })
    expect(result).toEqual({ ok: true, reservation: { date: DATE, pool: 'recheck', calls: 6 } })
    expect(send).toHaveBeenCalledTimes(1)
    expect(input(0)).toEqual(reserveInput(SITE_KEY, '#calls', 'recheckCalls', 6, 994))
  })

  it('refuses on a site conflict and alerts once', async () => {
    const { quota, send, notify, input } = setup(['conflict', 'ok'])
    const result = await quota.reserve({ pool: 'member', googleSub: '111', calls: 6 })
    expect(result).toEqual({ ok: false, reason: 'daily_limit' })
    expect(send).toHaveBeenCalledTimes(2)
    expect(input(1)).toEqual(ALERT_INPUT)
    expect(notify).toHaveBeenCalledTimes(1)
    const [subject, text] = notify.mock.calls[0]!
    expect(subject).toBe(SUBJECT)
    expect(text).toContain('2000')
    expect(text).toBe(
      `The site limit (2000 Web Risk calls) was reached on ${DATE}. Link checks are refused until tomorrow.`,
    )
  })

  it('does not notify when the alert was already sent today', async () => {
    const { quota, send, notify } = setup(['conflict', 'conflict'])
    const result = await quota.reserve({ pool: 'recheck', calls: 6 })
    expect(result).toEqual({ ok: false, reason: 'daily_limit' })
    expect(send).toHaveBeenCalledTimes(2)
    expect(notify).not.toHaveBeenCalled()
  })

  it('refunds the site calls and alerts on a member conflict', async () => {
    const { quota, send, notify, input } = setup(['ok', 'conflict', 'ok', 'ok'])
    const result = await quota.reserve({ pool: 'member', googleSub: '111', calls: 6 })
    expect(result).toEqual({ ok: false, reason: 'daily_limit' })
    expect(send).toHaveBeenCalledTimes(4)
    expect(input(2)).toEqual(refundInput(SITE_KEY, '#calls', 'memberCalls', -6))
    expect(input(3)).toEqual(ALERT_INPUT)
    expect(notify).toHaveBeenCalledWith(SUBJECT, expect.stringContaining('member limit (150'))
  })

  it('refuses calls above the pool limit without a write', async () => {
    const { quota, send } = setup()
    const result = await quota.reserve({ pool: 'member', googleSub: '111', calls: 2001 })
    expect(result).toEqual({ ok: false, reason: 'daily_limit' })
    expect(send).not.toHaveBeenCalled()
  })

  it('logs and still refuses when notify rejects', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { quota } = setup(['conflict', 'ok'], () => Promise.reject(new Error('mail down')))
    const result = await quota.reserve({ pool: 'recheck', calls: 6 })
    expect(result).toEqual({ ok: false, reason: 'daily_limit' })
    expect(error).toHaveBeenCalledWith('Notify failed')
  })

  it('propagates errors that are not conflicts', async () => {
    const send = vi.fn<DocSend>(() => Promise.reject(new Error('throttled')))
    const quota = dynamoQuota({
      tableName: TABLE,
      send,
      limits: LIMITS,
      timeZone: 'Asia/Dubai',
      now: () => NOW,
      notify: () => Promise.resolve(),
    })
    await expect(quota.reserve({ pool: 'recheck', calls: 1 })).rejects.toThrow('throttled')
  })
})

describe('dynamoQuota.refund', () => {
  it('refunds unused calls on the site and member counters', async () => {
    const { quota, send, input } = setup()
    await quota.refund(MEMBER_RESERVATION, 4)
    expect(send).toHaveBeenCalledTimes(2)
    expect(input(0)).toEqual(refundInput(SITE_KEY, '#calls', 'memberCalls', -4))
    expect(input(1)).toEqual(refundInput(MEMBER_KEY, '#checks', 'checks', -4))
  })

  it('keeps one member check when nothing was used', async () => {
    const { quota, send, input } = setup()
    await quota.refund(MEMBER_RESERVATION, 6)
    expect(send).toHaveBeenCalledTimes(2)
    expect(input(0)).toEqual(refundInput(SITE_KEY, '#calls', 'memberCalls', -6))
    expect(input(1)).toEqual(refundInput(MEMBER_KEY, '#checks', 'checks', -5))
  })

  it('skips the member update when the refund is zero', async () => {
    const { quota, send, input } = setup()
    await quota.refund({ ...MEMBER_RESERVATION, calls: 1 }, 1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(input(0)).toEqual(refundInput(SITE_KEY, '#calls', 'memberCalls', -1))
  })

  it('refunds recheck calls on the site counter only', async () => {
    const { quota, send, input } = setup()
    await quota.refund({ date: DATE, pool: 'recheck', calls: 6 }, 6)
    expect(send).toHaveBeenCalledTimes(1)
    expect(input(0)).toEqual(refundInput(SITE_KEY, '#calls', 'recheckCalls', -6))
  })

  it('does nothing when no calls are unused', async () => {
    const { quota, send } = setup()
    await quota.refund(MEMBER_RESERVATION, 0)
    expect(send).not.toHaveBeenCalled()
  })
})

describe('dynamoQuota leases', () => {
  it('acquires the lease with a token and an expiry', async () => {
    const { quota, command, input } = setup()
    await expect(quota.acquireLease('111')).resolves.toBe('token-1')
    expect(command(0)).toBeInstanceOf(PutCommand)
    expect(input(0)).toEqual({
      TableName: TABLE,
      Item: { ...LEASE_KEY, until: NOW + 30_000, token: 'token-1' },
      ConditionExpression: 'attribute_not_exists(pk) OR #until <= :now',
      ExpressionAttributeNames: { '#until': 'until' },
      ExpressionAttributeValues: { ':now': NOW },
    })
  })

  it('returns undefined when the lease is held', async () => {
    const { quota } = setup(['conflict'])
    await expect(quota.acquireLease('111')).resolves.toBeUndefined()
  })

  it('releases the lease only for its token', async () => {
    const { quota, command, input } = setup()
    await quota.releaseLease('111', 'token-1')
    expect(command(0)).toBeInstanceOf(DeleteCommand)
    expect(input(0)).toEqual({
      TableName: TABLE,
      Key: LEASE_KEY,
      ConditionExpression: '#token = :token',
      ExpressionAttributeNames: { '#token': 'token' },
      ExpressionAttributeValues: { ':token': 'token-1' },
    })
  })

  it('ignores a release conflict', async () => {
    const { quota } = setup(['conflict'])
    await expect(quota.releaseLease('111', 'token-1')).resolves.toBeUndefined()
  })
})

describe('logNotify', () => {
  it('resolves and logs the subject', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await expect(logNotify('Subject', 'Body')).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith('Notify', { subject: 'Subject', text: 'Body' })
  })
})
