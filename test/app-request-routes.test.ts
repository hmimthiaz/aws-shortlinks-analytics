import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { Actor, ActorState } from '../functions/app/actor.js'
import { createApi } from '../functions/app/api.js'
import type { IdClaims } from '../functions/app/id-token.js'
import { encodeIndexCursor } from '../functions/app/index-cursor.js'
import type { InviteStore } from '../functions/app/invite-store.js'
import type { RequestItem, RequestStore } from '../functions/app/request-store.js'
import { addressDigest } from '../src/shared/address-key.js'
import { MailDisabledError, type MailMessage } from '../src/shared/mailer.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { testBlockedCodes } from './helpers/blocked-codes.js'

const NOW = Date.parse('2026-12-03T10:00:00.000Z')
const DAY = 86_400_000
const config = loadConfig('test/fixtures/deploy.json')
const settings = {
  ...settingsFromConfig(config, { app: `app.${config.domain}` }),
  invitesEnabled: true,
}
const ADMIN = { email: 'ops@example.com', googleSub: '1234567890' }

const claims: IdClaims = {
  sub: 'sub-2',
  email: 'A@x.test',
  emailVerified: true,
  googleSub: '555',
  hd: null,
}
const adminClaims: IdClaims = { ...claims, email: 'ops@example.com', googleSub: '1234567890' }

function actorOf(state: ActorState, isAdmin = false): Actor {
  const c = isAdmin ? adminClaims : claims
  return {
    claims: c,
    googleSub: c.googleSub!,
    emailNorm: isAdmin ? 'ops@example.com' : 'a@x.test',
    isAdmin,
    state,
  }
}

const stored: RequestItem = {
  googleSub: '111',
  email: 'A@x.test',
  emailNorm: 'a@x.test',
  reason: 'Friend of Sam',
  state: 'pending',
  createdAt: '2026-12-03T09:00:00.000Z',
  expiresAt: NOW + DAY,
  ttl: 1,
}

function cancelled(...codes: string[]) {
  return new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  })
}

function setup(over: { invitesEnabled?: boolean } = {}) {
  const requests = {
    get: vi.fn().mockResolvedValue(stored),
    put: vi.fn().mockResolvedValue(true),
    listByState: vi.fn().mockResolvedValue({ requests: [stored] }),
    countByState: vi.fn().mockResolvedValue(0),
    getAddr: vi.fn().mockResolvedValue(undefined),
    approveItems: vi.fn().mockReturnValue(['a0', 'a1', 'a2', 'a3', 'a4']),
    rejectItems: vi.fn().mockReturnValue(['r0', 'r1']),
    transact: vi.fn().mockResolvedValue(undefined),
    updateProfile: vi.fn().mockResolvedValue(undefined),
  } satisfies RequestStore & Record<string, unknown>
  const mailer = { send: vi.fn<(message: MailMessage) => Promise<void>>().mockResolvedValue() }
  const api = createApi({
    links: {
      create: vi.fn(),
      get: vi.fn(),
      ownerLinks: vi.fn(),
      ownerCounts: vi.fn(),
      allLinks: vi.fn(),
      update: vi.fn(),
      clearSafety: vi.fn(),
      softDelete: vi.fn(),
      restore: vi.fn(),
      markRemovedByAdmin: vi.fn(),
    },
    quota: { reserveLink: vi.fn(), releaseLink: vi.fn() },
    readDays: vi.fn(),
    checkLink: vi.fn(),
    blocklist: {} as never,
    blockedCodes: testBlockedCodes,
    startJob: vi.fn(),
    requests,
    messages: {} as never,
    members: {} as never,
    tableName: 'data',
    send: vi.fn(),
    mailer,
    invites: {} as InviteStore,
    loadAddressKey: () => Promise.resolve('k'),
    admin: ADMIN,
    settings: { ...settings, ...over },
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now: () => NOW,
  })
  const call = (
    method: string,
    path: string,
    extra: { body?: unknown; query?: Record<string, string>; actor?: Actor } = {},
  ) => {
    const actor = extra.actor ?? actorOf('stranger')
    return api({
      method,
      path,
      query: extra.query ?? {},
      body: extra.body,
      claims: actor.claims,
      actor,
    })
  }
  return { requests, mailer, call }
}

interface Body {
  error?: string
  nextCursor?: string | null
  counts?: unknown
  member?: unknown
  request?: unknown
}
const parse = (r: { body?: string | undefined }) => JSON.parse(r.body ?? '{}') as Body
const code = (r: { body?: string | undefined }) => parse(r).error
const admin = () => actorOf('member', true)
const decide = (createdAt = stored.createdAt) => ({ actor: admin(), body: { createdAt } })
afterEach(() => vi.restoreAllMocks())

describe('request profile', () => {
  it("stores the sign-in's name and picture on a new request", async () => {
    const { requests, call } = setup()
    const actor = actorOf('stranger')
    const profiled = {
      ...actor,
      claims: {
        ...claims,
        name: 'Ann Lee',
        picture: 'https://lh3.googleusercontent.com/a',
        authTime: 1700,
      },
    }
    await call('POST', '/api/requests', { body: { reason: 'Friend' }, actor: profiled })
    expect(requests.put.mock.calls[0]![0]).toMatchObject({
      name: 'Ann Lee',
      picture: 'https://lh3.googleusercontent.com/a',
      profileAt: 1700,
    })
  })

  it('lists requests with their name and picture', async () => {
    const { requests, call } = setup()
    requests.listByState.mockResolvedValue({
      requests: [
        {
          ...stored,
          name: 'Ann Lee',
          picture: 'https://lh3.googleusercontent.com/a',
          profileAt: 1700,
        },
      ],
    })
    const res = await call('GET', '/api/admin/requests', { actor: admin() })
    const item = (JSON.parse(res.body ?? '{}') as { items: Record<string, unknown>[] }).items[0]
    expect(item).toMatchObject({ name: 'Ann Lee', picture: 'https://lh3.googleusercontent.com/a' })
    expect(item).not.toHaveProperty('profileAt')
  })
})

describe('POST /api/requests', () => {
  it('stores a pending request', async () => {
    const { requests, call } = setup()
    const res = await call('POST', '/api/requests', { body: { reason: ' Friend of Sam ' } })
    expect(res.statusCode).toBe(201)
    expect(JSON.parse(res.body ?? '')).toEqual({ state: 'pending' })
    const expiresAt = NOW + 14 * DAY
    expect(requests.put).toHaveBeenCalledWith(
      {
        googleSub: '555',
        email: 'A@x.test',
        emailNorm: 'a@x.test',
        reason: 'Friend of Sam',
        state: 'pending',
        createdAt: '2026-12-03T10:00:00.000Z',
        expiresAt,
        ttl: Math.ceil(expiresAt / 1000),
      },
      NOW,
    )
  })

  it('is closed while invites are off, before any read', async () => {
    const { requests, call } = setup({ invitesEnabled: false })
    const res = await call('POST', '/api/requests', { body: { reason: 'x' } })
    expect(res.statusCode).toBe(403)
    expect(code(res)).toBe('requests_closed')
    expect(requests.getAddr).not.toHaveBeenCalled()
    expect(requests.put).not.toHaveBeenCalled()
  })

  it.each([
    ['too long', { reason: 'x'.repeat(501) }],
    ['empty', { reason: '' }],
    ['extra key', { reason: 'x', more: 1 }],
  ])('rejects a %s body', async (_name, body) => {
    const { requests, call } = setup()
    const res = await call('POST', '/api/requests', { body })
    expect(res.statusCode).toBe(400)
    expect(code(res)).toBe('invalid_request')
    expect(requests.put).not.toHaveBeenCalled()
  })

  it.each(['pending', 'rejected', 'member', 'blocked'] as const)(
    'refuses a %s actor',
    async (state) => {
      const { call } = setup()
      const res = await call('POST', '/api/requests', {
        body: { reason: 'x' },
        actor: actorOf(state),
      })
      expect(res.statusCode).toBe(state === 'member' ? 409 : state === 'blocked' ? 409 : 409)
      expect(code(res)).toBe('cannot_request')
    },
  )

  it('refuses an unverified email', async () => {
    const { call } = setup()
    const actor = actorOf('stranger')
    const res = await call('POST', '/api/requests', {
      body: { reason: 'x' },
      actor: { ...actor, claims: { ...claims, emailVerified: false } },
    })
    expect(res.statusCode).toBe(403)
    expect(code(res)).toBe('email_unverified')
  })

  it('refuses a rejected address inside its cooldown', async () => {
    const { requests, call } = setup()
    requests.getAddr.mockResolvedValue({ rejectedUntil: NOW + 1 })
    const res = await call('POST', '/api/requests', { body: { reason: 'x' } })
    expect(res.statusCode).toBe(409)
    expect(requests.getAddr).toHaveBeenCalledWith(addressDigest('k', 'a@x.test'))
    expect(requests.put).not.toHaveBeenCalled()
  })

  it('answers 409 on a put conflict', async () => {
    const { requests, call } = setup()
    requests.put.mockResolvedValue(false)
    const res = await call('POST', '/api/requests', { body: { reason: 'x' } })
    expect(res.statusCode).toBe(409)
    expect(code(res)).toBe('cannot_request')
  })
})

describe('GET /api/admin/requests', () => {
  it('lists pending requests by default', async () => {
    const { requests, call } = setup()
    const res = await call('GET', '/api/admin/requests', { actor: admin() })
    expect(res.statusCode).toBe(200)
    expect(requests.listByState).toHaveBeenCalledWith('pending', undefined, { now: NOW })
    expect(JSON.parse(res.body ?? '')).toEqual({
      items: [
        {
          googleSub: '111',
          email: 'A@x.test',
          reason: 'Friend of Sam',
          state: 'pending',
          createdAt: '2026-12-03T09:00:00.000Z',
          expiresAt: new Date(NOW + DAY).toISOString(),
        },
      ],
      nextCursor: null,
      counts: { pending: 0, rejected: 0 },
    })
  })

  it('searches with a normalised q and counts both states on the first batch', async () => {
    const { requests, call } = setup()
    requests.countByState.mockImplementation((state: string) =>
      Promise.resolve(state === 'pending' ? 3 : 2),
    )
    const res = await call('GET', '/api/admin/requests', {
      actor: admin(),
      query: { q: '  Promo ' },
    })
    expect(requests.listByState).toHaveBeenCalledWith('pending', undefined, {
      now: NOW,
      q: 'promo',
    })
    expect(requests.countByState.mock.calls).toEqual([
      ['pending', NOW],
      ['rejected', NOW],
    ])
    expect(parse(res).counts).toEqual({ pending: 3, rejected: 2 })
  })

  it('rejects a q that is too short', async () => {
    const { call } = setup()
    const res = await call('GET', '/api/admin/requests', { actor: admin(), query: { q: 'x' } })
    expect(res.statusCode).toBe(400)
    expect(code(res)).toBe('invalid_request')
  })

  it('passes a cursor for the same state and returns the next one', async () => {
    const { requests, call } = setup()
    const key = { pk: 'REQUEST#1', sk: 'REQUEST', gsi1pk: 'REQUESTS#rejected', gsi1sk: 'g' }
    requests.listByState.mockResolvedValue({ requests: [], nextKey: key })
    const res = await call('GET', '/api/admin/requests', {
      actor: admin(),
      query: { state: 'rejected', cursor: encodeIndexCursor(key) },
    })
    expect(requests.listByState).toHaveBeenCalledWith('rejected', key, { now: NOW })
    expect(parse(res).nextCursor).toBe(encodeIndexCursor(key))
    expect(parse(res)).not.toHaveProperty('counts')
    expect(requests.countByState).not.toHaveBeenCalled()
  })

  it.each<Record<string, string>>([
    { state: 'other' },
    { cursor: '!!' },
    {
      state: 'pending',
      cursor: encodeIndexCursor({ pk: 'a', sk: 'b', gsi1pk: 'REQUESTS#rejected', gsi1sk: 'c' }),
    },
  ])('rejects bad query %j', async (query) => {
    const { call } = setup()
    const res = await call('GET', '/api/admin/requests', { actor: admin(), query })
    expect(res.statusCode).toBe(400)
    expect(code(res)).toBe('invalid_request')
  })
})

describe('approve', () => {
  const path = '/api/admin/requests/111/approve'

  it('runs the five items and sends the welcome mail without the reason', async () => {
    const { requests, mailer, call } = setup()
    const res = await call('POST', path, decide())
    expect(res.statusCode).toBe(200)
    expect(requests.approveItems).toHaveBeenCalledWith(
      stored,
      stored.createdAt,
      addressDigest('k', 'a@x.test'),
      NOW,
    )
    expect(requests.transact).toHaveBeenCalledWith(['a0', 'a1', 'a2', 'a3', 'a4'])
    expect(parse(res).member).toMatchObject({ googleSub: '111', via: 'request' })
    expect(mailer.send).toHaveBeenCalledTimes(1)
    const message = mailer.send.mock.calls[0]![0]
    expect(message).toMatchObject({
      to: 'A@x.test',
      subject: "You're in: welcome to example.com",
      tags: { kind: 'welcome' },
    })
    expect(message.text).not.toContain('Friend of Sam')
    expect(message.html).toContain('>A@x.test</a></b>')
    expect(message.text).toContain(`Open example.com: ${settings.appOrigin}/`)
  })

  it('answers 404 for a missing request', async () => {
    const { requests, call } = setup()
    requests.get.mockResolvedValue(undefined)
    expect((await call('POST', path, decide())).statusCode).toBe(404)
  })

  it.each([
    [['ConditionalCheckFailed', 'None', 'None', 'None', 'None'], 'request_not_pending'],
    [['None', 'ConditionalCheckFailed', 'None', 'None', 'None'], 'already_member'],
    [['None', 'None', 'ConditionalCheckFailed', 'None', 'None'], 'blocked'],
    [['None', 'None', 'None', 'ConditionalCheckFailed', 'None'], 'blocked'],
    [['None', 'None', 'None', 'None', 'ConditionalCheckFailed'], 'already_member'],
  ])('maps cancellation %j to %s', async (codes, error) => {
    const { mailer, requests, call } = setup()
    requests.transact.mockRejectedValue(cancelled(...codes))
    const res = await call('POST', path, decide())
    expect(res.statusCode).toBe(409)
    expect(code(res)).toBe(error)
    expect(mailer.send).not.toHaveBeenCalled()
  })

  it('rethrows a transaction conflict', async () => {
    const { requests, call } = setup()
    requests.transact.mockRejectedValue(cancelled('TransactionConflict'))
    await expect(call('POST', path, decide())).rejects.toBeInstanceOf(TransactionCanceledException)
  })

  it('ignores a disabled mailer silently', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { mailer, call } = setup()
    mailer.send.mockRejectedValue(new MailDisabledError())
    expect((await call('POST', path, decide())).statusCode).toBe(200)
    expect(error).not.toHaveBeenCalled()
  })

  it('logs another mail error and still answers 200', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { mailer, call } = setup()
    mailer.send.mockRejectedValue(new Error('failed for a@x.test'))
    expect((await call('POST', path, decide())).statusCode).toBe(200)
    expect(error).toHaveBeenCalledExactlyOnceWith('Approval mail failed', { error: 'Error' })
  })

  it('hides the route from a non-admin', async () => {
    const { call } = setup()
    expect((await call('POST', path, { actor: actorOf('member') })).statusCode).toBe(404)
  })

  it('answers 404 for a non-numeric sub', async () => {
    const { call } = setup()
    const res = await call('POST', '/api/admin/requests/abc/approve', decide())
    expect(res.statusCode).toBe(404)
  })
})

describe.each(['approve', 'reject'])('%s checks the shown request', (verb) => {
  const path = `/api/admin/requests/111/${verb}`

  it.each([
    ['no body', undefined],
    ['no createdAt', {}],
    ['a non-ISO createdAt', { createdAt: 'yesterday' }],
    ['an extra field', { createdAt: stored.createdAt, x: 1 }],
  ])('rejects %s', async (_name, body) => {
    const { requests, call } = setup()
    const res = await call('POST', path, { actor: admin(), body })
    expect(res.statusCode).toBe(400)
    expect(requests.transact).not.toHaveBeenCalled()
  })

  it('answers request_changed when the stored request is newer than the shown one', async () => {
    const { requests, call } = setup()
    const res = await call('POST', path, decide('2026-12-01T09:00:00.000Z'))
    expect(res.statusCode).toBe(409)
    expect(parse(res)).toEqual({
      error: 'request_changed',
      message: 'This request changed. Reload and try again.',
    })
    expect(requests.transact).not.toHaveBeenCalled()
  })

  it('answers request_changed when the request was replaced before the write', async () => {
    const { requests, call } = setup()
    requests.get
      .mockResolvedValueOnce(stored)
      .mockResolvedValueOnce({ ...stored, createdAt: '2026-12-03T09:30:00.000Z' })
    requests.transact.mockRejectedValue(cancelled('ConditionalCheckFailed', 'None', 'None', 'None'))
    const res = await call('POST', path, decide())
    expect(res.statusCode).toBe(409)
    expect(code(res)).toBe('request_changed')
  })
})

describe('reject', () => {
  const path = '/api/admin/requests/111/reject'

  it('builds the items from the request, its address and the cooldown', async () => {
    const { requests, call } = setup()
    const addr = { memoryUntil: NOW + 90 * DAY }
    requests.getAddr.mockResolvedValue(addr)
    const res = await call('POST', path, decide())
    const until = NOW + 30 * DAY
    expect(res.statusCode).toBe(200)
    expect(requests.getAddr).toHaveBeenCalledWith(addressDigest('k', 'a@x.test'))
    expect(requests.rejectItems).toHaveBeenCalledWith(
      stored,
      stored.createdAt,
      addressDigest('k', 'a@x.test'),
      addr,
      until,
      NOW,
    )
    expect(requests.transact).toHaveBeenCalledWith(['r0', 'r1'])
    expect(parse(res).request).toMatchObject({
      state: 'rejected',
      decidedAt: '2026-12-03T10:00:00.000Z',
      expiresAt: new Date(until).toISOString(),
    })
  })

  it('answers 409 when the request is no longer pending', async () => {
    const { requests, call } = setup()
    requests.transact.mockRejectedValue(cancelled('ConditionalCheckFailed', 'None'))
    const res = await call('POST', path, decide())
    expect(res.statusCode).toBe(409)
    expect(code(res)).toBe('request_not_pending')
  })

  it('answers 404 for a missing request', async () => {
    const { requests, call } = setup()
    requests.get.mockResolvedValue(undefined)
    expect((await call('POST', path, decide())).statusCode).toBe(404)
  })

  it('re-reads the address once when it changed and retries', async () => {
    const { requests, call } = setup()
    const later = { memoryUntil: NOW + 90 * DAY }
    requests.getAddr.mockResolvedValueOnce(undefined).mockResolvedValueOnce(later)
    requests.transact
      .mockRejectedValueOnce(cancelled('None', 'ConditionalCheckFailed'))
      .mockResolvedValueOnce(undefined)
    const res = await call('POST', path, decide())
    expect(res.statusCode).toBe(200)
    expect(requests.getAddr).toHaveBeenCalledTimes(2)
    expect(requests.rejectItems).toHaveBeenLastCalledWith(
      stored,
      stored.createdAt,
      addressDigest('k', 'a@x.test'),
      later,
      NOW + 30 * DAY,
      NOW,
    )
  })

  it('answers 409 conflict when the address changes twice', async () => {
    const { requests, call } = setup()
    requests.transact.mockRejectedValue(cancelled('None', 'ConditionalCheckFailed'))
    const res = await call('POST', path, decide())
    expect(res.statusCode).toBe(409)
    expect(code(res)).toBe('conflict')
    expect(requests.transact).toHaveBeenCalledTimes(2)
  })
})
