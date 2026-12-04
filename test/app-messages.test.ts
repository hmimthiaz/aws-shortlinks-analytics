import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { Actor } from '../functions/app/actor.js'
import { createApi, type ApiRequest } from '../functions/app/api.js'
import type { ContactStore, MessageItem } from '../functions/app/contact-store.js'
import type { IdClaims } from '../functions/app/id-token.js'
import { encodeIndexCursor } from '../functions/app/index-cursor.js'
import type { InviteStore } from '../functions/app/invite-store.js'
import type { RequestStore } from '../functions/app/request-store.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { disabledMailer } from './helpers/mailer.js'

const NOW = Date.UTC(2026, 11, 3, 10)
const ID = '0b0e3a52-5d6c-4a54-9d0c-5b6a2f1c7e11'
const ADMIN = { email: 'ops@example.com', googleSub: '1234567890' }
const adminClaims: IdClaims = {
  sub: 'sub-1',
  email: ADMIN.email,
  emailVerified: true,
  googleSub: ADMIN.googleSub,
  hd: null,
}
const memberClaims: IdClaims = { ...adminClaims, email: 'm@x.test', googleSub: '777' }
const config = loadConfig('test/fixtures/deploy.json')
const base = settingsFromConfig(config, { app: `app.${config.domain}` })
const formOn = { projectId: 'p', siteKey: 'k', minScore: 0.5 }

const stored: MessageItem = {
  id: ID,
  receivedAt: '2026-12-03T09:00:00.000Z',
  topic: 'question',
  name: 'Sam',
  email: 'sam@x.test',
  message: 'Hello',
  shortLink: 'https://example.com/abc',
  score: 0.9,
  read: false,
  expiresAt: NOW + 86_400_000,
}

function actorOf(claims: IdClaims): Actor {
  const googleSub = claims.googleSub ?? ''
  return {
    claims,
    googleSub,
    emailNorm: claims.email,
    isAdmin: googleSub === ADMIN.googleSub,
    state: 'member',
  }
}

function setup(options: { form?: boolean; publishForm?: boolean; withStore?: boolean } = {}) {
  const store = {
    list: vi.fn().mockResolvedValue({ messages: [stored] }),
    countUnread: vi.fn().mockResolvedValue(3),
    get: vi.fn().mockResolvedValue(stored),
    setRead: vi.fn().mockResolvedValue(true),
    remove: vi.fn().mockResolvedValue(undefined),
  }
  const { form = true, publishForm = true, withStore = true } = options
  const settings = {
    ...base,
    ...(form ? { contactForm: { ...formOn, publishForm } } : {}),
  }
  const api = createApi({
    links: {} as never,
    quota: {} as never,
    readDays: vi.fn(),
    checkLink: vi.fn(),
    blocklist: {} as never,
    startJob: vi.fn(),
    requests: { countByState: vi.fn().mockResolvedValue(0) } as unknown as RequestStore,
    ...(withStore ? { contacts: store as unknown as ContactStore } : {}),
    invites: {
      counts: vi.fn().mockResolvedValue({ pending: 0, available: 0 }),
    } as unknown as InviteStore,
    members: {} as never,
    tableName: 'data',
    send: vi.fn().mockResolvedValue({}),
    mailer: disabledMailer(),
    loadAddressKey: () => Promise.resolve('k'),
    admin: ADMIN,
    settings,
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now: () => NOW,
  })
  const call = (
    method: string,
    path: string,
    extra: Partial<Pick<ApiRequest, 'query' | 'body'>> & { claims?: IdClaims } = {},
  ) => {
    const claims = extra.claims ?? adminClaims
    return api({
      method,
      path,
      query: {},
      body: undefined,
      ...extra,
      claims,
      actor: actorOf(claims),
    })
  }
  return { store, call }
}

const parse = (result: { body?: string }) =>
  JSON.parse(result.body ?? '{}') as Record<string, unknown>

describe('admin messages list', () => {
  it('lists messages with the unread count on the first batch', async () => {
    const { store, call } = setup()
    const res = await call('GET', '/api/admin/messages', { query: { topic: 'harm', q: 'sam' } })
    expect(res.statusCode).toBe(200)
    expect(store.list).toHaveBeenCalledWith(undefined, { topic: 'harm', q: 'sam', now: NOW })
    expect(parse(res)).toEqual({
      items: [{ ...stored, expiresAt: new Date(stored.expiresAt).toISOString() }],
      nextCursor: null,
      counts: { unread: 3 },
    })
  })

  it('round-trips the cursor and leaves counts out of later batches', async () => {
    const { store, call } = setup()
    const key = { pk: 'MSG#a', sk: 'MSG', gsi1pk: 'MESSAGES', gsi1sk: '2026#a' }
    store.list.mockResolvedValueOnce({ messages: [stored], nextKey: key })
    const first = parse(await call('GET', '/api/admin/messages'))
    expect(first.nextCursor).toBe(encodeIndexCursor(key))
    const next = await call('GET', '/api/admin/messages', {
      query: { cursor: first.nextCursor as string },
    })
    expect(store.list).toHaveBeenLastCalledWith(key, { now: NOW })
    expect(parse(next)).not.toHaveProperty('counts')
    expect(store.countUnread).toHaveBeenCalledTimes(1)
  })

  it('rejects a bad topic, a bad cursor and a cursor for another index', async () => {
    const { call } = setup()
    const other = encodeIndexCursor({ pk: 'a', sk: 'b', gsi1pk: 'REQUESTS#pending', gsi1sk: 'c' })
    for (const query of [{ topic: 'spam' }, { cursor: 'nope' }, { cursor: other }]) {
      const res = await call('GET', '/api/admin/messages', { query })
      expect(res.statusCode).toBe(400)
      expect(parse(res).error).toBe('invalid_request')
    }
  })

  it('answers other methods 405', async () => {
    const { call } = setup()
    expect((await call('POST', '/api/admin/messages')).statusCode).toBe(405)
  })
})

describe('admin message item', () => {
  const path = `/api/admin/messages/${ID}`

  it('opens a message', async () => {
    const { store, call } = setup()
    const res = await call('GET', path)
    expect(res.statusCode).toBe(200)
    expect(store.get).toHaveBeenCalledWith(ID, NOW)
    expect((parse(res).message as MessageItem).id).toBe(ID)
  })

  it('answers 404 for a missing message', async () => {
    const { store, call } = setup()
    store.get.mockResolvedValue(undefined)
    expect((await call('GET', path)).statusCode).toBe(404)
  })

  it('marks a message read', async () => {
    const { store, call } = setup()
    const res = await call('PATCH', path, { body: { read: true } })
    expect(res.statusCode).toBe(200)
    expect(store.setRead).toHaveBeenCalledWith(ID, true, NOW)
    expect(parse(res)).toHaveProperty('message')
  })

  it('rejects a patch body that is not exactly the read flag', async () => {
    const { store, call } = setup()
    for (const body of [{ read: 'yes' }, { read: true, extra: 1 }, undefined]) {
      expect((await call('PATCH', path, { body })).statusCode).toBe(400)
    }
    expect(store.setRead).not.toHaveBeenCalled()
  })

  it('answers 404 when patching a missing message', async () => {
    const { store, call } = setup()
    store.setRead.mockResolvedValue(false)
    expect((await call('PATCH', path, { body: { read: false } })).statusCode).toBe(404)
  })

  it('deletes a message', async () => {
    const { store, call } = setup()
    const res = await call('DELETE', path)
    expect(res.statusCode).toBe(204)
    expect(store.remove).toHaveBeenCalledWith(ID)
  })

  it('answers 404 for an id that is not a UUID and 405 for other methods', async () => {
    const { store, call } = setup()
    expect((await call('GET', '/api/admin/messages/abc')).statusCode).toBe(404)
    expect((await call('DELETE', '/api/admin/messages/abc')).statusCode).toBe(404)
    expect(store.remove).not.toHaveBeenCalled()
    expect((await call('PUT', path)).statusCode).toBe(405)
  })

  it('answers 404 on every message path when the form is off', async () => {
    const { call } = setup({ form: false, withStore: false })
    expect((await call('GET', '/api/admin/messages')).statusCode).toBe(404)
    expect((await call('GET', path)).statusCode).toBe(404)
    expect((await call('DELETE', path)).statusCode).toBe(404)
  })

  it('answers 404 on every message path for a member', async () => {
    const { store, call } = setup()
    for (const [method, p] of [
      ['GET', '/api/admin/messages'],
      ['GET', path],
      ['PATCH', path],
      ['DELETE', path],
    ] as const) {
      expect((await call(method, p, { claims: memberClaims })).statusCode).toBe(404)
    }
    expect(store.list).not.toHaveBeenCalled()
    expect(store.remove).not.toHaveBeenCalled()
  })
})

describe('/api/me contact fields', () => {
  it('shows contactForm only when the form is published', async () => {
    const on = parse(await setup().call('GET', '/api/me'))
    expect(on.contactForm).toBe(true)
    const hidden = parse(await setup({ publishForm: false }).call('GET', '/api/me'))
    expect(hidden.contactForm).toBe(false)
    const off = parse(await setup({ form: false, withStore: false }).call('GET', '/api/me'))
    expect(off.contactForm).toBe(false)
  })

  it('gives the unread count to the admin only', async () => {
    const { store, call } = setup()
    expect(parse(await call('GET', '/api/me')).unreadMessages).toBe(3)
    expect(store.countUnread).toHaveBeenCalledWith(NOW)
    const member = parse(await call('GET', '/api/me', { claims: memberClaims }))
    expect(member).not.toHaveProperty('unreadMessages')
    const noStore = parse(await setup({ withStore: false }).call('GET', '/api/me'))
    expect(noStore).not.toHaveProperty('unreadMessages')
  })
})
