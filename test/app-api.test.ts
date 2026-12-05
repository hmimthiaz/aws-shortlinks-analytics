import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { Actor } from '../functions/app/actor.js'
import { createApi, type ApiRequest } from '../functions/app/api.js'
import type { IdClaims } from '../functions/app/id-token.js'
import { encodeAllLinksCursor, encodeIndexCursor } from '../functions/app/index-cursor.js'
import type { LinkView } from '../functions/app/link-store.js'
import { linkKey } from '../src/shared/link-item.js'
import { allLinksIndexKey, linkIndexKey } from '../src/shared/table-keys.js'
import type { InviteStore } from '../functions/app/invite-store.js'
import type { RequestStore } from '../functions/app/request-store.js'
import { disabledMailer } from './helpers/mailer.js'
import { settingsFromConfig, type RuntimeSettings } from '../src/shared/settings.js'
import { testBlockedCodes } from './helpers/blocked-codes.js'

const claims: IdClaims = {
  sub: 'sub-1',
  email: 'ops@example.com',
  emailVerified: true,
  googleSub: '1234567890',
  hd: null,
}
const ADMIN = { email: 'ops@example.com', googleSub: '1234567890' }
const config = loadConfig('test/fixtures/deploy.json')
const base = settingsFromConfig(config, { app: `app.${config.domain}` })
const settings: RuntimeSettings = {
  ...base,
  invitesEnabled: false,
  limits: { ...base.limits, requestReasonMaxChars: 500 },
}

function actorFor(c: IdClaims, extra: Partial<Actor> = {}): Actor {
  const googleSub = c.googleSub ?? ''
  const isAdmin = googleSub === ADMIN.googleSub
  return {
    claims: c,
    googleSub,
    emailNorm: c.email.toLowerCase(),
    isAdmin,
    state: 'member',
    ...extra,
  }
}
const STRANGER = {
  sub: 'sub-9',
  email: 'Someone@X.test',
  emailVerified: true,
  googleSub: '555',
  hd: null,
}
const NOW = '2026-12-02T06:00:00.000Z'

function view(code: string): LinkView {
  return { code, status: 'active', createdAt: NOW, destination: 'https://example.org/' }
}

function setup() {
  const links = {
    create: vi.fn(),
    get: vi.fn().mockResolvedValue({ ...view('abc'), ownerId: claims.googleSub }),
    ownerLinks: vi.fn(),
    ownerCounts: vi.fn().mockResolvedValue({ active: 3, deleted: 1 }),
    allLinks: vi.fn(),
    update: vi.fn(),
    clearSafety: vi.fn(),
    softDelete: vi.fn(),
    restore: vi.fn(),
    markRemovedByAdmin: vi.fn(),
  }
  const quota = { reserveLink: vi.fn(), releaseLink: vi.fn() }
  const blocklist = {
    list: vi.fn(),
    get: vi.fn(),
    draft: vi.fn(),
    activate: vi.fn(),
    remove: vi.fn(),
    setPreviewCount: vi.fn(),
    saveSweep: vi.fn(),
    finishSweep: vi.fn(),
  }
  const startJob = vi.fn().mockResolvedValue(undefined)
  const readDays = vi.fn().mockResolvedValue([])
  const checkLink = vi.fn().mockResolvedValue({
    ok: true,
    reached: true,
    addresses: ['https://example.org/'],
    chain: ['example.org/'],
  })
  const members = { profiles: vi.fn().mockResolvedValue(new Map()) }
  const requests = { get: vi.fn(), countByState: vi.fn().mockResolvedValue(2) }
  const api = createApi({
    links: links,
    quota,
    readDays,
    checkLink,
    blocklist,
    blockedCodes: testBlockedCodes,
    startJob,
    requests: requests as unknown as RequestStore,
    messages: { countUnread: vi.fn().mockResolvedValue(0) } as never,
    invites: {
      counts: vi.fn().mockResolvedValue({ pending: 1, available: 4 }),
      get: vi.fn().mockResolvedValue(undefined),
    } as unknown as InviteStore,
    members: members as never,
    tableName: 'data',
    send: vi.fn().mockResolvedValue({}),
    mailer: disabledMailer(),
    loadAddressKey: () => Promise.resolve('k'),
    admin: ADMIN,
    settings,
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now: () => Date.UTC(2026, 11, 2, 6),
  })
  const call = (
    method: string,
    path: string,
    extra: Partial<Pick<ApiRequest, 'query' | 'body' | 'claims' | 'actor'>> = {},
  ) => {
    const c = extra.claims ?? claims
    return api({
      method,
      path,
      query: {},
      body: undefined,
      claims: c,
      actor: actorFor(c),
      ...extra,
    })
  }
  return { links, members, requests, quota, readDays, checkLink, blocklist, startJob, call }
}

const parse = (result: { body?: string }) =>
  JSON.parse(result.body ?? '') as Record<string, unknown> & { nextCursor?: unknown }

describe('app api', () => {
  it('describes a stranger on /api/me', async () => {
    const { call } = setup()
    const actor = actorFor(STRANGER, { state: 'stranger' })
    const res = await call('GET', '/api/me', { claims: STRANGER, actor })
    expect(res.statusCode).toBe(200)
    expect(parse(res)).toEqual({
      email: 'Someone@X.test',
      googleSub: '555',
      state: 'stranger',
      isAdmin: false,
      domain: 'example.com',
      contactEmail: settings.contactEmail,
      requestReasonMaxChars: 500,
      requestsOpen: false,
      contactForm: false,
    })
  })

  it('adds the Google name and picture to /api/me when the sign-in has them', async () => {
    const { call } = setup()
    const claims = { ...STRANGER, name: 'Ann Lee', picture: 'https://lh3.googleusercontent.com/a' }
    const res = await call('GET', '/api/me', {
      claims,
      actor: actorFor(claims, { state: 'stranger' }),
    })
    expect(parse(res)).toMatchObject({
      name: 'Ann Lee',
      picture: 'https://lh3.googleusercontent.com/a',
    })
  })

  it('reports restoreUntil and retryAfter as ISO strings', async () => {
    const { call } = setup()
    const restoreUntil = Date.parse('2026-12-08T00:00:00.000Z')
    const deleted = actorFor(STRANGER, { state: 'deleted', restoreUntil })
    const res = await call('GET', '/api/me', { claims: STRANGER, actor: deleted })
    expect(parse(res).restoreUntil).toBe('2026-12-08T00:00:00.000Z')
    const retryAfter = Date.parse('2027-01-01T00:00:00.000Z')
    const rejected = actorFor(STRANGER, { state: 'rejected', retryAfter })
    const again = await call('GET', '/api/me', { claims: STRANGER, actor: rejected })
    expect(parse(again).retryAfter).toBe('2027-01-01T00:00:00.000Z')
  })

  it('flags adminSetup only for the verified admin email with another Google sub', async () => {
    const { call } = setup()
    const deployer = { ...claims, googleSub: '999' }
    const res = await call('GET', '/api/me', {
      claims: deployer,
      actor: actorFor(deployer, { state: 'stranger' }),
    })
    expect(parse(res)).toMatchObject({ adminSetup: true, isAdmin: false })
    const unverified = { ...deployer, emailVerified: false }
    const plain = await call('GET', '/api/me', {
      claims: unverified,
      actor: actorFor(unverified, { state: 'stranger' }),
    })
    expect(parse(plain)).not.toHaveProperty('adminSetup')
    const admin = await call('GET', '/api/me')
    expect(parse(admin)).toMatchObject({ isAdmin: true, state: 'member' })
    expect(parse(admin)).not.toHaveProperty('adminSetup')
  })

  it('shows invite counts on /api/me for a member and none for the admin', async () => {
    const { call } = setup()
    const member = await call('GET', '/api/me', { claims: STRANGER, actor: actorFor(STRANGER) })
    expect(parse(member)).toMatchObject({
      invites: { pending: 1, available: 4 },
      invitesOpen: false,
    })
    const admin = await call('GET', '/api/me')
    expect(parse(admin)).not.toHaveProperty('invites')
    expect(parse(admin)).toHaveProperty('invitesOpen', false)
  })

  it('sends the join date to a member with a record and to no one else', async () => {
    const { call } = setup()
    const record = { joinedAt: '2026-11-20T08:00:00.000Z' } as Actor['member']
    const joined = await call('GET', '/api/me', {
      claims: STRANGER,
      actor: actorFor(STRANGER, { member: record }),
    })
    expect(parse(joined)).toHaveProperty('joinedAt', '2026-11-20T08:00:00.000Z')
    const noRecord = await call('GET', '/api/me')
    expect(parse(noRecord)).not.toHaveProperty('joinedAt')
    const deleted = await call('GET', '/api/me', {
      claims: STRANGER,
      actor: actorFor(STRANGER, { state: 'deleted', member: record }),
    })
    expect(parse(deleted)).not.toHaveProperty('joinedAt')
  })

  it('sends settings and links today to members and pending requests to the admin', async () => {
    const { call, requests } = setup()
    const member = parse(
      await call('GET', '/api/me', { claims: STRANGER, actor: actorFor(STRANGER) }),
    )
    expect(member).toMatchObject({
      settings: { linksPerUserPerDay: settings.limits.linksPerUserPerDay },
      linksToday: 0,
    })
    expect(member).not.toHaveProperty('pendingRequests')
    const admin = parse(await call('GET', '/api/me'))
    expect(admin).toMatchObject({ pendingRequests: 2 })
    expect(admin).toHaveProperty('settings')
    expect(requests.countByState).toHaveBeenCalledWith('pending', Date.UTC(2026, 11, 2, 6))
    expect(admin).not.toHaveProperty('linksToday')
    const stranger = parse(
      await call('GET', '/api/me', {
        claims: STRANGER,
        actor: actorFor(STRANGER, { state: 'stranger' }),
      }),
    )
    expect(stranger).not.toHaveProperty('settings')
    expect(stranger).not.toHaveProperty('linksToday')
    expect(stranger).not.toHaveProperty('pendingRequests')
    expect(Object.keys(member.settings as object).sort()).toEqual(
      [
        'timeZone',
        'linksPerUserPerDay',
        'openInvitesPerMember',
        'inviteExpiryDays',
        'deletedLinkRecoveryDays',
        'deletedAccountRecoveryDays',
        'editCooldownHours',
        'recheckIntervalDays',
        'maxRedirectHops',
        'pendingRequestDays',
        'rejectionCooldownDays',
      ].sort(),
    )
  })

  it('gates routes by actor state and role', async () => {
    const { links, call } = setup()
    links.allLinks.mockResolvedValue({ links: [] })
    links.ownerLinks.mockResolvedValue({ links: [] })
    const stranger = { claims: STRANGER, actor: actorFor(STRANGER, { state: 'stranger' }) }
    const strangerAdmin = await call('GET', '/api/admin/links', stranger)
    expect([strangerAdmin.statusCode, parse(strangerAdmin).error]).toEqual([404, 'not_found'])
    const strangerLinks = await call('GET', '/api/links', stranger)
    expect([strangerLinks.statusCode, parse(strangerLinks).error]).toEqual([403, 'not_approved'])
    const strangerAccept = await call('POST', '/api/invites/accept', {
      ...stranger,
      body: { token: 'A'.repeat(43) },
    })
    expect([strangerAccept.statusCode, parse(strangerAccept).error]).toEqual([
      409,
      'invite_invalid',
    ])
    const strangerInvites = await call('GET', '/api/invites', stranger)
    expect([strangerInvites.statusCode, parse(strangerInvites).error]).toEqual([
      403,
      'not_approved',
    ])
    const member = { claims: STRANGER, actor: actorFor(STRANGER) }
    const memberLinks = await call('GET', '/api/links', member)
    expect(memberLinks.statusCode).toBe(200)
    expect(links.ownerLinks).toHaveBeenCalledWith('555', {}, undefined)
    const memberAdminLinks = await call('GET', '/api/admin/links', member)
    expect(memberAdminLinks.statusCode).toBe(404)
    const memberBlocklist = await call('GET', '/api/admin/blocklist', member)
    expect(memberBlocklist.statusCode).toBe(404)
    const accountAdmin: [string, string][] = [
      ['GET', '/api/admin/members'],
      ['GET', '/api/admin/members/111'],
      ['PATCH', '/api/admin/members/111'],
      ['DELETE', '/api/admin/members/111'],
      ['POST', '/api/admin/members/111/block'],
      ['POST', '/api/admin/members/111/unblock'],
      ['GET', '/api/admin/blocks'],
      ['POST', '/api/admin/blocks'],
      ['DELETE', '/api/admin/blocks/sub/111'],
    ]
    for (const [method, path] of accountAdmin) {
      const res = await call(method, path, member)
      expect([path, res.statusCode, parse(res).error]).toEqual([path, 404, 'not_found'])
    }
    expect(links.allLinks).not.toHaveBeenCalled()
    expect((await call('GET', '/api/admin/links')).statusCode).toBe(200)
    expect(links.allLinks).toHaveBeenCalledWith({}, undefined)
  })

  it('answers 405 for a write to /api/me', async () => {
    const { call } = setup()
    expect((await call('POST', '/api/me')).statusCode).toBe(405)
  })

  const allKey = (code: string) => ({
    ...linkKey(code),
    ...allLinksIndexKey('2026-12-01T00:00:00.000Z', code),
  })
  const ownKey = (owner: string) => ({
    ...linkKey('bbb'),
    ...linkIndexKey(owner, '2026-12-01T00:00:00.000Z', 'bbb'),
  })

  it('lists one All links page and encodes the next cursor', async () => {
    const { links, call } = setup()
    const [a, b] = [view('aaa'), view('bbb')]
    links.allLinks.mockResolvedValue({ links: [a, b], nextKey: allKey('bbb') })
    const res = await call('GET', '/api/admin/links')
    expect(links.allLinks).toHaveBeenCalledWith({}, undefined)
    expect(res.statusCode).toBe(200)
    expect(parse(res)).toEqual({ items: [a, b], nextCursor: encodeAllLinksCursor(allKey('bbb')) })
    links.allLinks.mockResolvedValue({ links: [a] })
    expect(parse(await call('GET', '/api/admin/links')).nextCursor).toBeNull()
    expect((await call('POST', '/api/admin/links')).statusCode).toBe(405)
  })

  it('maps All links params and a cursor, and rejects a wrong cursor', async () => {
    const { links, call } = setup()
    links.allLinks.mockResolvedValue({ links: [] })
    await call('GET', '/api/admin/links', {
      query: { status: 'hold', q: 'Doc', cursor: encodeAllLinksCursor(allKey('bbb')) },
    })
    expect(links.allLinks).toHaveBeenCalledWith({ status: 'hold', q: 'doc' }, allKey('bbb'))
    links.allLinks.mockClear()
    for (const cursor of ['bad!', encodeIndexCursor(ownKey('999'))]) {
      const res = await call('GET', '/api/admin/links', { query: { cursor } })
      expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_cursor'])
    }
    const bad = await call('GET', '/api/admin/links', { query: { status: 'nope' } })
    expect([bad.statusCode, parse(bad).error]).toEqual([400, 'invalid_request'])
    expect(links.allLinks).not.toHaveBeenCalled()
  })

  it('filters All links by deleted, but not a member own list', async () => {
    const { links, call } = setup()
    links.allLinks.mockResolvedValue({ links: [] })
    await call('GET', '/api/admin/links', { query: { status: 'deleted' } })
    expect(links.allLinks).toHaveBeenCalledWith({ status: 'deleted' }, undefined)
    const own = await call('GET', '/api/links', { query: { status: 'deleted' } })
    expect([own.statusCode, parse(own).error]).toEqual([400, 'invalid_request'])
  })

  it('adds the owner profile to All links items with one profiles call', async () => {
    const { links, members, call } = setup()
    const [a, b, c, d] = [view('aaa'), view('bbb'), view('ccc'), view('ddd')]
    a.ownerId = '1'
    b.ownerId = '1'
    c.ownerId = '2'
    links.allLinks.mockResolvedValue({ links: [a, b, c, d] })
    members.profiles.mockResolvedValue(new Map([['1', { email: 'one@example.com', name: 'One' }]]))
    const items = parse(await call('GET', '/api/admin/links')).items as Record<string, unknown>[]
    expect(members.profiles).toHaveBeenCalledTimes(1)
    expect(members.profiles).toHaveBeenCalledWith(['1', '2'])
    expect(items.map((item) => item.owner)).toEqual([
      { email: 'one@example.com', name: 'One' },
      { email: 'one@example.com', name: 'One' },
      undefined,
      undefined,
    ])
    expect(items[2]).not.toHaveProperty('owner')
    links.allLinks.mockResolvedValue({ links: [d] })
    members.profiles.mockClear()
    await call('GET', '/api/admin/links')
    expect(members.profiles).not.toHaveBeenCalled()
  })

  it('maps own-list params and never adds an owner', async () => {
    const { links, members, call } = setup()
    const a = view('aaa')
    a.ownerId = '1234567890'
    links.ownerLinks.mockResolvedValue({ links: [a] })
    const res = await call('GET', '/api/links', { query: { status: 'paused', q: 'Doc' } })
    expect(links.ownerLinks).toHaveBeenCalledWith(
      '1234567890',
      { status: 'paused', q: 'doc' },
      undefined,
    )
    expect(parse(res).items).toEqual([a])
    await call('GET', '/api/links', { query: { deleted: '1' } })
    expect(links.ownerLinks).toHaveBeenLastCalledWith('1234567890', { deleted: true }, undefined)
    expect(members.profiles).not.toHaveBeenCalled()
  })

  it('counts own links only on an unfiltered first page', async () => {
    const { links, call } = setup()
    links.ownerLinks.mockResolvedValue({ links: [] })
    for (const query of [{ status: 'paused' }, { q: 'doc' }]) {
      const res = await call('GET', '/api/links', { query })
      expect(parse(res)).not.toHaveProperty('counts')
    }
    expect(links.ownerCounts).not.toHaveBeenCalled()
    const res = await call('GET', '/api/links')
    expect(parse(res).counts).toEqual({ active: 3, deleted: 1 })
    expect(links.ownerCounts).toHaveBeenCalledWith('1234567890')
  })

  it('rejects a bad own-list status or search', async () => {
    const { links, call } = setup()
    for (const query of [{ status: 'nope' }, { q: 'a' }, { deleted: '0' }]) {
      const res = await call('GET', '/api/links', { query })
      expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_request'])
    }
    expect(links.ownerLinks).not.toHaveBeenCalled()
  })

  it('accepts an own-links cursor only for the actor partition', async () => {
    const { links, call } = setup()
    links.ownerLinks.mockResolvedValue({ links: [] })
    const other = await call('GET', '/api/links', {
      query: { cursor: encodeIndexCursor(ownKey('999')) },
    })
    expect([other.statusCode, parse(other).error]).toEqual([400, 'invalid_cursor'])
    expect(links.ownerLinks).not.toHaveBeenCalled()
    const own = await call('GET', '/api/links', {
      query: { cursor: encodeIndexCursor(ownKey('1234567890')) },
    })
    expect(own.statusCode).toBe(200)
    expect(links.ownerLinks).toHaveBeenCalledWith('1234567890', {}, ownKey('1234567890'))
    expect(parse(own)).not.toHaveProperty('counts')
    expect(links.ownerCounts).not.toHaveBeenCalled()
  })

  it('creates a link with and without a custom code', async () => {
    const { links, call } = setup()
    const link = view('abc')
    links.create.mockResolvedValue({ ok: true, link })
    const res = await call('POST', '/api/links', { body: { destination: 'https://Example.org' } })
    expect(links.create).toHaveBeenCalledWith({
      destination: 'https://example.org/',
      redirectChain: ['example.org/'],
      lastCheckedAt: NOW,
      ownerId: '1234567890',
      now: NOW,
    })
    expect(res.statusCode).toBe(201)
    expect(parse(res)).toEqual({ link })
    links.get.mockResolvedValue(undefined)
    await call('POST', '/api/links', {
      body: { destination: 'https://Example.org', code: 'My-Link' },
    })
    expect(links.get).toHaveBeenCalledWith('my-link')
    expect(links.create).toHaveBeenLastCalledWith({
      destination: 'https://example.org/',
      redirectChain: ['example.org/'],
      lastCheckedAt: NOW,
      ownerId: '1234567890',
      now: NOW,
      code: 'my-link',
    })
  })

  it('checks the destination before creating', async () => {
    const { links, checkLink, call } = setup()
    links.create.mockResolvedValue({ ok: true, link: view('abc') })
    const res = await call('POST', '/api/links', { body: { destination: 'https://example.org' } })
    expect(checkLink).toHaveBeenCalledWith({
      url: 'https://example.org/',
      pool: 'member',
      googleSub: '1234567890',
    })
    expect(res.statusCode).toBe(201)
  })

  it.each([
    [
      { ok: false, reason: 'web_risk', threats: ['MALWARE'] },
      422,
      'link_refused',
      'Google Web Risk lists this address as unsafe.',
    ],
    [
      { ok: false, reason: 'blocklist', entryId: 'e1' },
      422,
      'link_refused',
      'This address is blocked on example.com.',
    ],
    [
      { ok: false, reason: 'check_unavailable' },
      503,
      'check_unavailable',
      "Couldn't check this link right now. Try again.",
    ],
    [
      { ok: false, reason: 'daily_limit' },
      429,
      'daily_limit',
      'Daily limit reached. Try again tomorrow.',
    ],
    [
      { ok: false, reason: 'check_busy' },
      429,
      'check_busy',
      'Another link check is running. Try again in a moment.',
    ],
  ])('refuses a create when the check fails: %o', async (result, status, error, message) => {
    const { links, checkLink, call } = setup()
    checkLink.mockResolvedValue(result)
    const res = await call('POST', '/api/links', { body: { destination: 'https://example.org' } })
    expect(res.statusCode).toBe(status)
    expect(parse(res)).toEqual({ error, message })
    expect(links.create).not.toHaveBeenCalled()
  })

  it('does not check an invalid destination or custom code', async () => {
    const { checkLink, call } = setup()
    const post = (body: unknown) => call('POST', '/api/links', { body })
    expect((await post({ destination: 'ftp://x' })).statusCode).toBe(400)
    expect((await post({ destination: 'https://example.org', code: 'admin' })).statusCode).toBe(400)
    expect(checkLink).not.toHaveBeenCalled()
  })

  it('checks a patched destination', async () => {
    const { links, checkLink, call } = setup()
    links.update.mockResolvedValue({ ok: true, link: view('abc') })
    const patch = (body: unknown) => call('PATCH', '/api/links/abc', { body })
    let res = await patch({ destination: 'https://example.net/' })
    expect(res.statusCode).toBe(200)
    expect(checkLink).toHaveBeenCalledWith({
      url: 'https://example.net/',
      pool: 'member',
      googleSub: '1234567890',
    })
    expect(links.update).toHaveBeenCalledWith(
      'abc',
      { destination: 'https://example.net/', redirectChain: ['example.org/'], lastCheckedAt: NOW },
      ['1234567890'],
      NOW,
    )
    links.update.mockClear()
    checkLink.mockResolvedValue({ ok: false, reason: 'web_risk', threats: ['MALWARE'] })
    res = await patch({ destination: 'https://example.net/' })
    expect([res.statusCode, parse(res).error]).toEqual([422, 'link_refused'])
    expect(links.update).not.toHaveBeenCalled()
    checkLink.mockClear()
    links.update.mockResolvedValue({ ok: true, link: view('abc') })
    await patch({ disabled: true })
    expect(checkLink).not.toHaveBeenCalled()
  })

  it('rejects bad create requests', async () => {
    const { links, call } = setup()
    const post = (body: unknown) => call('POST', '/api/links', { body })
    let res = await post({ destination: 'https://example.org', code: 'admin' })
    expect([res.statusCode, parse(res).error]).toEqual([400, 'code_unavailable'])
    res = await post({ destination: 'https://example.org', code: 'my--link' })
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_code'])
    res = await post({ destination: 'ftp://x' })
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_destination'])
    expect(parse(res).message).toBe('Destination must be an http(s) URL.')
    res = await post({ destination: 'https://example.org', owner: 'x' })
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_request'])
    res = await post(undefined)
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_request'])
    expect(links.create).not.toHaveBeenCalled()
    links.create.mockResolvedValue({ ok: false, reason: 'code_taken' })
    res = await post({ destination: 'https://example.org' })
    expect([res.statusCode, parse(res).error]).toEqual([409, 'code_taken'])
    links.create.mockResolvedValue({ ok: false, reason: 'code_generation_failed' })
    res = await post({ destination: 'https://example.org' })
    expect([res.statusCode, parse(res).error]).toEqual([503, 'code_generation_failed'])
  })

  it('patches links and maps failures', async () => {
    const { links, call } = setup()
    const patch = (body: unknown) => call('PATCH', '/api/links/abc', { body })
    let res = await patch({})
    expect(parse(res).error).toBe('invalid_request')
    res = await patch({ status: 'removed' })
    expect(parse(res).error).toBe('invalid_request')
    res = await patch({ destination: 'https://example.com/x' })
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_destination'])
    res = await patch({ status: 'disabled' })
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_request'])
    expect(links.update).not.toHaveBeenCalled()
    links.update.mockResolvedValue({ ok: true, link: view('abc') })
    res = await patch({ disabled: true })
    expect(res.statusCode).toBe(200)
    expect(links.update).toHaveBeenCalledWith('abc', { disabled: true }, ['1234567890'], NOW)
    links.update.mockResolvedValue({ ok: false, reason: 'link_removed' })
    res = await patch({ disabled: false })
    expect([res.statusCode, parse(res).error]).toEqual([409, 'link_removed'])
    links.update.mockResolvedValue({ ok: false, reason: 'not_found' })
    res = await patch({ disabled: false })
    expect([res.statusCode, parse(res).error]).toEqual([404, 'not_found'])
  })

  it('refuses to enable a member link its owner switched off', async () => {
    const { links, call } = setup()
    const memberLink = { ...view('abc'), status: 'disabled' as const, ownerId: '555' }
    links.get.mockResolvedValue({ ...memberLink, ownerDisabled: true })
    const res = await call('PATCH', '/api/links/abc', { body: { disabled: false } })
    expect([res.statusCode, parse(res)]).toEqual([
      409,
      { error: 'owner_disabled', message: 'The owner switched this link off.' },
    ])
    expect(links.update).not.toHaveBeenCalled()
    links.get.mockResolvedValue({ ...memberLink, ownerDisabled: true, adminDisabled: true })
    links.update.mockResolvedValue({ ok: true, link: view('abc') })
    expect((await call('PATCH', '/api/links/abc', { body: { disabled: false } })).statusCode).toBe(
      200,
    )
  })

  it('gets and soft-deletes links by normalized code', async () => {
    const { links, call } = setup()
    links.get.mockResolvedValue(view('abc'))
    await call('GET', '/api/links/ABC')
    expect(links.get).toHaveBeenCalledWith('abc')
    links.get.mockClear()
    const res = await call('GET', '/api/links/a.b')
    expect(res.statusCode).toBe(404)
    expect(links.get).not.toHaveBeenCalled()
    links.softDelete.mockResolvedValue({ ok: true, link: view('abc') })
    await call('DELETE', '/api/links/abc')
    expect(links.softDelete).toHaveBeenCalledWith('abc', NOW, undefined, true)
  })

  it('reads stats for the default and a bad range', async () => {
    const { readDays, call } = setup()
    const res = await call('GET', '/api/links/abc/stats')
    expect(res.statusCode).toBe(200)
    expect(readDays).toHaveBeenCalledWith('abc', '2026-11-03', '2026-12-02')
    readDays.mockClear()
    const bad = await call('GET', '/api/links/abc/stats', { query: { from: 'x' } })
    expect([bad.statusCode, parse(bad).error]).toEqual([400, 'invalid_range'])
    expect(readDays).not.toHaveBeenCalled()
  })

  it('answers 405 and 404 for other routes', async () => {
    const { call } = setup()
    expect((await call('PUT', '/api/links')).statusCode).toBe(405)
    expect((await call('GET', '/api/nope')).statusCode).toBe(404)
  })
})
