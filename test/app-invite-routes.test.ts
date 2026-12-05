import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { Actor } from '../functions/app/actor.js'
import { createApi } from '../functions/app/api.js'
import { encodeIndexCursor } from '../functions/app/index-cursor.js'
import type { IdClaims } from '../functions/app/id-token.js'
import type { InviteItem, InviteStore, SendResult } from '../functions/app/invite-store.js'
import type { MemberItem, MemberStore } from '../functions/app/member-store.js'
import type { RequestStore } from '../functions/app/request-store.js'
import type { MailMessage } from '../src/shared/mailer.js'
import { normaliseEmail } from '../src/shared/email.js'
import { inviteIndexKey } from '../src/shared/table-keys.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { testBlockedCodes } from './helpers/blocked-codes.js'

const NOW = Date.parse('2026-12-03T10:00:00.000Z')
const DAY = 86_400_000
const TOKEN = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE'
const INVITE_ID = 'VtX6czP210fbQsI5QH5dpMMvTHnzXQkrE0_TWkAtnFw'
const config = loadConfig('test/fixtures/deploy.json')
const base = settingsFromConfig(config, { app: `app.${config.domain}` })
const ADMIN = { email: 'ops@example.com', googleSub: '1234567890' }

const claims: IdClaims = {
  sub: 'sub-2',
  email: 'Me@x.test',
  emailVerified: true,
  googleSub: '555',
  hd: null,
}

function actorOf(isAdmin = false, member?: Partial<MemberItem>): Actor {
  const c = isAdmin ? { ...claims, email: ADMIN.email, googleSub: ADMIN.googleSub } : claims
  return {
    claims: c,
    googleSub: c.googleSub!,
    emailNorm: isAdmin ? ADMIN.email : 'me@x.test',
    isAdmin,
    state: 'member',
    ...(member ? { member: member as MemberItem } : {}),
  }
}

function invite(over: Partial<InviteItem> = {}): InviteItem {
  return {
    inviteId: 'id1',
    inviterSub: '555',
    email: 'a@x.test',
    sentTo: 'A@x.test',
    addr: 'secret-addr',
    slot: '00',
    sentAt: '2026-12-03T09:00:00.000Z',
    expiresAt: NOW + DAY,
    state: 'open',
    ttl: 1,
    ...over,
  }
}

function setup(over: { invitesEnabled?: boolean; emailsEnabled?: boolean } = {}) {
  const sent = invite({ inviteId: INVITE_ID, email: 'testuser@gmail.com' })
  const invites = {
    send: vi.fn().mockResolvedValue({ ok: true, invite: sent } satisfies SendResult),
    withdraw: vi.fn().mockResolvedValue(undefined),
    listByInviter: vi.fn().mockResolvedValue({ invites: [invite()] }),
    counts: vi.fn().mockResolvedValue({ pending: 1, available: 4 }),
    get: vi.fn().mockResolvedValue(undefined),
    accept: vi.fn().mockResolvedValue({ ok: true }),
  }
  const mailer = { send: vi.fn<(message: MailMessage) => Promise<void>>().mockResolvedValue() }
  const members = { profiles: vi.fn().mockResolvedValue(new Map()) }
  const inviteCap = {
    reserve: vi.fn<(nowMs: number) => Promise<boolean>>().mockResolvedValue(true),
    refund: vi.fn<(nowMs: number) => Promise<void>>().mockResolvedValue(),
  }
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
    requests: { get: vi.fn() } as unknown as RequestStore,
    messages: {} as never,
    invites: invites as unknown as InviteStore,
    members: members as unknown as MemberStore,
    tableName: 'data',
    send: vi.fn(),
    mailer,
    loadAddressKey: () => Promise.resolve('k'),
    admin: ADMIN,
    settings: { ...base, invitesEnabled: true, emailsEnabled: true, ...over },
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now: () => NOW,
    randomToken: () => TOKEN,
    inviteCap,
  })
  const call = (
    method: string,
    path: string,
    extra: { body?: unknown; query?: Record<string, string>; actor?: Actor } = {},
  ) => {
    const actor = extra.actor ?? actorOf()
    return api({
      method,
      path,
      query: extra.query ?? {},
      body: extra.body,
      claims: actor.claims,
      actor,
    })
  }
  return { invites, members, mailer, inviteCap, call }
}

interface Body {
  error?: string
  message?: string
  invite?: Record<string, unknown>
  items?: Record<string, unknown>[]
  invites?: unknown
}
const parse = (result: { body?: string }) => JSON.parse(result.body ?? '') as Body
const post = (email: string) => ({ body: { email } })

describe('invite routes', () => {
  it('refuses while a switch is off or the member has invites off', async () => {
    for (const over of [{ invitesEnabled: false }, { emailsEnabled: false }]) {
      const { invites, call } = setup(over)
      const res = await call('POST', '/api/invites', post('b@x.test'))
      expect([res.statusCode, parse(res).error]).toEqual([403, 'invites_off'])
      expect(invites.send).not.toHaveBeenCalled()
    }
    const { invites, call } = setup()
    const off = await call('POST', '/api/invites', {
      ...post('b@x.test'),
      actor: actorOf(false, { invitesOff: 'admin' }),
    })
    expect([off.statusCode, parse(off).error]).toEqual([403, 'invites_off'])
    const admin = await call('POST', '/api/invites', { ...post('b@x.test'), actor: actorOf(true) })
    expect(admin.statusCode).toBe(201)
    expect(invites.send).toHaveBeenCalledWith(expect.objectContaining({ isAdmin: true }))
  })

  it.each([
    [false, 'a member'],
    [true, 'the admin'],
  ])('names the inviter from the sign-in name (admin %s)', async (isAdmin, role) => {
    const { mailer, call } = setup()
    const actor = actorOf(isAdmin, isAdmin ? undefined : { extraInvites: 2 })
    await call('POST', '/api/invites', {
      ...post('b@x.test'),
      actor: { ...actor, claims: { ...actor.claims, name: 'Omar Hassan' } },
    })
    const message = mailer.send.mock.calls[0]![0]
    expect(message.subject).toBe('Omar Hassan invited you to example.com')
    expect(message.text).toContain(`), ${role}, invited b@x.test.`)
  })

  it('sends with the hashed token and mails the link', async () => {
    const { invites, mailer, call } = setup()
    const res = await call('POST', '/api/invites', {
      ...post('Test.User@gmail.com'),
      actor: actorOf(false, { extraInvites: 2 }),
    })
    expect(res.statusCode).toBe(201)
    expect(invites.send).toHaveBeenCalledWith(
      expect.objectContaining({
        inviteId: INVITE_ID,
        emailNorm: 'testuser@gmail.com',
        sentTo: 'Test.User@gmail.com',
        slots: base.limits.openInvitesPerMember + 2,
        isAdmin: false,
      }),
    )
    expect(mailer.send).toHaveBeenCalledOnce()
    const message = mailer.send.mock.calls[0]![0]
    expect(message.to).toBe('Test.User@gmail.com')
    expect(message.subject).toBe('Me@x.test invited you to example.com')
    expect(message.html).toBeDefined()
    expect(message.text).toContain(`https://app.example.com/#/invite/${TOKEN}`)
    expect(message.tags).toEqual({ kind: 'invite', inviter: '555' })
    expect(res.body).not.toContain('addr')
    expect(res.body).not.toContain('inviterSub')
  })

  it('maps store refusals and bad input', async () => {
    const { invites, call } = setup()
    const own = await call('POST', '/api/invites', post('ME@x.test'))
    expect([own.statusCode, parse(own).error]).toEqual([409, 'cannot_invite'])
    const bodies: string[] = []
    for (const reason of ['address_refused', 'blocked']) {
      invites.send.mockResolvedValueOnce({ ok: false, reason })
      const res = await call('POST', '/api/invites', post('b@x.test'))
      expect(res.statusCode).toBe(409)
      bodies.push(res.body ?? '')
    }
    expect(bodies[0]).toBe(bodies[1])
    expect(parse({ body: bodies[0] })).toEqual({
      error: 'cannot_invite',
      message: "We can't invite this address.",
    })
    invites.send.mockResolvedValueOnce({ ok: false, reason: 'no_slot' })
    const full = await call('POST', '/api/invites', post('b@x.test'))
    expect([full.statusCode, parse(full).error]).toEqual([409, 'no_invites_left'])
    invites.send.mockResolvedValueOnce({ ok: false, reason: 'inviter_not_allowed' })
    const notAllowed = await call('POST', '/api/invites', post('b@x.test'))
    expect([notAllowed.statusCode, parse(notAllowed).error]).toEqual([403, 'invites_off'])
    expect((await call('POST', '/api/invites', post('x'))).statusCode).toBe(400)
    const extra = await call('POST', '/api/invites', { body: { email: 'b@x.test', more: 1 } })
    expect(extra.statusCode).toBe(400)
  })

  it('withdraws the invite and refunds the cap when the mail fails', async () => {
    const { invites, mailer, inviteCap, call } = setup()
    mailer.send.mockRejectedValueOnce(new Error('ses down for b@x.test'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const res = await call('POST', '/api/invites', post('b@x.test'))
    expect(spy).toHaveBeenCalledWith('Invite mail failed', { error: 'Error' })
    spy.mockRestore()
    expect([res.statusCode, parse(res).error]).toEqual([503, 'mail_failed'])
    expect(invites.withdraw).toHaveBeenCalledOnce()
    expect(invites.withdraw).toHaveBeenCalledWith(INVITE_ID)
    expect(inviteCap.refund).toHaveBeenCalledOnce()
  })

  it('tags an admin invite without an inviter', async () => {
    const { mailer, call } = setup()
    const res = await call('POST', '/api/invites', { ...post('b@x.test'), actor: actorOf(true) })
    expect(res.statusCode).toBe(201)
    expect(mailer.send.mock.calls[0]![0].tags).toEqual({ kind: 'invite' })
  })

  it('refuses with daily_limit when the invite email cap is spent', async () => {
    const { invites, mailer, inviteCap, call } = setup()
    inviteCap.reserve.mockResolvedValueOnce(false)
    const res = await call('POST', '/api/invites', post('b@x.test'))
    expect(res.statusCode).toBe(429)
    expect(parse(res)).toEqual({
      error: 'daily_limit',
      message: 'Daily limit reached. Try again tomorrow.',
    })
    expect(inviteCap.reserve).toHaveBeenCalledWith(NOW)
    expect(invites.send).not.toHaveBeenCalled()
    expect(mailer.send).not.toHaveBeenCalled()
  })

  it('tells the sender the address already belongs to a member', async () => {
    const { invites, mailer, inviteCap, call } = setup()
    invites.send.mockResolvedValueOnce({ ok: false, reason: 'already_member' })
    const res = await call('POST', '/api/invites', post('b@x.test'))
    expect(res.statusCode).toBe(409)
    expect(parse(res)).toMatchObject({
      error: 'already_member',
      message: 'This person is already a member.',
    })
    expect(inviteCap.refund).toHaveBeenCalledWith(NOW)
    expect(mailer.send).not.toHaveBeenCalled()
  })

  it('refunds the cap when the store refuses', async () => {
    const { invites, mailer, inviteCap, call } = setup()
    invites.send.mockResolvedValueOnce({ ok: false, reason: 'address_refused' })
    const res = await call('POST', '/api/invites', post('b@x.test'))
    expect([res.statusCode, parse(res).error]).toEqual([409, 'cannot_invite'])
    expect(inviteCap.refund).toHaveBeenCalledOnce()
    expect(inviteCap.refund).toHaveBeenCalledWith(NOW)
    expect(mailer.send).not.toHaveBeenCalled()
  })

  it('lists the actor own invites and shows past-due open ones as expired', async () => {
    const { invites, call } = setup()
    invites.listByInviter.mockResolvedValue({
      invites: [
        invite({ sentTo: 'Test.User@gmail.com' }),
        invite({ inviteId: 'id2', expiresAt: NOW - 1 }),
        invite({ inviteId: 'id3', state: 'accepted', email: undefined, sentTo: undefined }),
      ],
    })
    const res = await call('GET', '/api/invites')
    expect(invites.listByInviter).toHaveBeenCalledWith('555', undefined)
    const body = parse(res)
    expect(body.items?.map((i) => i.state)).toEqual(['open', 'expired', 'accepted'])
    expect(body.items?.[0]?.email).toBe('Test.User@gmail.com')
    expect(body.items?.[1]?.email).toBe('A@x.test')
    expect(body.items?.[2]).not.toHaveProperty('email')
    expect(body.invites).toEqual({ pending: 1, available: 4 })
    expect(res.body).not.toContain('secret-addr')
    const admin = await call('GET', '/api/invites', { actor: actorOf(true) })
    expect(parse(admin).invites).toBeNull()
    const bad = await call('GET', '/api/invites', { query: { cursor: '!!' } })
    expect([bad.statusCode, parse(bad).error]).toEqual([400, 'invalid_cursor'])
  })

  it('names an active joiner by name only, with one profile read for the unique subs', async () => {
    const { invites, members, call } = setup()
    invites.listByInviter.mockResolvedValue({
      invites: [
        invite({ state: 'accepted', acceptedBy: '777' }),
        invite({ inviteId: 'id2', state: 'accepted', acceptedBy: '888' }),
        invite({ inviteId: 'id3', state: 'accepted', acceptedBy: '777' }),
        invite({ inviteId: 'id4' }),
      ],
    })
    members.profiles.mockResolvedValue(
      new Map([
        [
          '777',
          { email: 'j@example.com', name: 'Jo', picture: 'https://p.test/j', status: 'active' },
        ],
      ]),
    )
    const body = parse(await call('GET', '/api/invites'))
    expect(members.profiles).toHaveBeenCalledTimes(1)
    expect(members.profiles).toHaveBeenCalledWith(['777', '888'])
    expect(body.items?.map((i) => i.acceptedByProfile)).toEqual([
      { name: 'Jo' },
      undefined,
      { name: 'Jo' },
      undefined,
    ])
    expect(JSON.stringify(body)).not.toContain('j@example.com')
    expect(JSON.stringify(body)).not.toContain('777')
  })

  it("keeps the joiner's account ID for the admin's own invites", async () => {
    const { invites, members, call } = setup()
    invites.listByInviter.mockResolvedValue({
      invites: [invite({ state: 'accepted', acceptedBy: '777' })],
    })
    members.profiles.mockResolvedValue(new Map())
    const body = parse(await call('GET', '/api/invites', { actor: actorOf(true) }))
    expect(body.items?.[0]).toHaveProperty('acceptedBy', '777')
  })

  it.each([
    ['without a name', { email: 'j@example.com', status: 'active' }],
    ['blocked', { email: 'j@example.com', name: 'Jo', status: 'blocked' }],
    ['deleted', { email: 'j@example.com', name: 'Jo', status: 'deleted' }],
  ])('gives a member no profile of a joiner %s', async (_, profile) => {
    const { invites, members, call } = setup()
    invites.listByInviter.mockResolvedValue({
      invites: [invite({ state: 'accepted', acceptedBy: '777' })],
    })
    members.profiles.mockResolvedValue(new Map([['777', profile]]))
    const body = parse(await call('GET', '/api/invites'))
    expect(body.items?.[0]).not.toHaveProperty('acceptedByProfile')
    expect(JSON.stringify(body)).not.toContain('j@example.com')
  })

  it('skips the profile read when no invite was accepted', async () => {
    const { members, call } = setup()
    await call('GET', '/api/invites')
    expect(members.profiles).not.toHaveBeenCalled()
  })

  it('accepts a cursor only for the actor own invites', async () => {
    const { invites, call } = setup()
    invites.listByInviter.mockResolvedValue({ invites: [] })
    const key = (sub: string) => ({
      pk: 'INVITE#i',
      sk: 'INVITE',
      ...inviteIndexKey(sub, '2026-12-01T00:00:00.000Z', 'i'),
    })
    const other = await call('GET', '/api/invites', {
      query: { cursor: encodeIndexCursor(key('999')) },
    })
    expect([other.statusCode, parse(other).error]).toEqual([400, 'invalid_cursor'])
    expect(invites.listByInviter).not.toHaveBeenCalled()
    const own = await call('GET', '/api/invites', {
      query: { cursor: encodeIndexCursor(key('555')) },
    })
    expect(own.statusCode).toBe(200)
    expect(invites.listByInviter).toHaveBeenCalledWith('555', key('555'))
  })

  it('refuses an address that cannot be normalised', async () => {
    const { invites, call } = setup()
    const res = await call('POST', '/api/invites', post('+x@gmail.com'))
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_request'])
    expect(invites.send).not.toHaveBeenCalled()
  })
})

describe('invite accept', () => {
  const INVALID = {
    error: 'invite_invalid',
    message: "This invite can't be used. Ask the person who invited you for a new one.",
  }
  const accepting = (over: Partial<IdClaims> = {}, state: Actor['state'] = 'stranger'): Actor => {
    const c = { ...claims, googleSub: '777', ...over }
    return {
      claims: c,
      googleSub: '777',
      emailNorm: normaliseEmail(c.email),
      isAdmin: false,
      state,
    }
  }
  const acceptCall = (call: ReturnType<typeof setup>['call'], actor: Actor, body?: unknown) =>
    call('POST', '/api/invites/accept', { body: body ?? { token: TOKEN }, actor })

  function withInvite(over: Partial<InviteItem> = {}) {
    const ctx = setup()
    ctx.invites.get.mockResolvedValue(invite({ inviteId: INVITE_ID, ...over }))
    return ctx
  }

  it("gives the new member the sign-in's name and picture", async () => {
    const { invites, call } = withInvite({ email: 'testuser@gmail.com' })
    const actor = accepting({
      email: 'testuser@gmail.com',
      emailVerified: true,
      hd: null,
      name: 'Ann Lee',
      picture: 'https://lh3.googleusercontent.com/a',
      authTime: 1700,
    })
    await acceptCall(call, actor)
    expect(invites.accept.mock.calls[0]![1]).toEqual({
      googleSub: '777',
      email: 'testuser@gmail.com',
      emailNorm: 'testuser@gmail.com',
      name: 'Ann Lee',
      picture: 'https://lh3.googleusercontent.com/a',
      profileAt: 1700,
    })
  })

  it('accepts a Gmail invite and passes the inviter check for a member inviter', async () => {
    const { invites, call } = withInvite({ email: 'testuser@gmail.com' })
    const actor = accepting({ email: 'Test.User+x@googlemail.com', emailVerified: true, hd: null })
    const res = await acceptCall(call, actor)
    expect([res.statusCode, JSON.parse(res.body ?? '')]).toEqual([200, { state: 'member' }])
    expect(invites.get).toHaveBeenCalledWith(INVITE_ID)
    expect(invites.accept).toHaveBeenCalledWith(
      expect.objectContaining({ inviteId: INVITE_ID }),
      { googleSub: '777', email: 'Test.User+x@googlemail.com', emailNorm: 'testuser@gmail.com' },
      NOW,
      true,
    )
  })

  it('skips the inviter check for the config admin and maps store refusals', async () => {
    const { invites, call } = withInvite({ email: 'me@x.test', inviterSub: ADMIN.googleSub })
    const actor = accepting({ hd: 'x.test' })
    expect((await acceptCall(call, actor)).statusCode).toBe(200)
    expect(invites.accept.mock.calls[0]![3]).toBe(false)
    invites.accept.mockResolvedValueOnce({ ok: false, reason: 'invite_invalid' })
    const refused = await acceptCall(call, actor)
    expect([refused.statusCode, parse(refused)]).toEqual([409, INVALID])
    invites.accept.mockResolvedValueOnce({ ok: false, reason: 'already_member' })
    expect(parse(await acceptCall(call, actor)).error).toBe('already_member')
  })

  it('requires the Workspace hosted domain for non-Gmail addresses', async () => {
    const { invites, call } = withInvite({ email: 'test.member@workspace.test' })
    const ok = await acceptCall(
      call,
      accepting({ email: 'test.member@workspace.test', hd: 'workspace.test' }),
    )
    expect(ok.statusCode).toBe(200)
    for (const hd of [null, 'other.ae']) {
      const res = await acceptCall(call, accepting({ email: 'test.member@workspace.test', hd }))
      expect([res.statusCode, parse(res)]).toEqual([409, INVALID])
    }
    expect(invites.accept).toHaveBeenCalledOnce()
  })

  it('refuses every mismatch with one identical body before writing', async () => {
    const workspace = { email: 'test.member@workspace.test', hd: 'workspace.test' }
    const cases: [Partial<InviteItem> | undefined, Partial<IdClaims>][] = [
      [
        { email: 'test.member@workspace.test' },
        { ...workspace, email: 'test.member2@workspace.test' },
      ],
      [{ email: 'test.member@workspace.test' }, { ...workspace, emailVerified: false }],
      [{ email: 'test.member@workspace.test', state: 'accepted' }, workspace],
      [{ email: 'test.member@workspace.test', expiresAt: NOW }, workspace],
      [undefined, workspace],
    ]
    const bodies = new Set<string>()
    for (const [over, claimOver] of cases) {
      const { invites, call } = over ? withInvite(over) : setup()
      const res = await acceptCall(call, accepting(claimOver))
      expect(res.statusCode).toBe(409)
      expect(parse(res)).toEqual(INVALID)
      expect(invites.accept).not.toHaveBeenCalled()
      bodies.add(res.body ?? '')
    }
    expect(bodies.size).toBe(1)
  })

  it('answers by actor state', async () => {
    const { invites, call } = withInvite({ email: 'me@x.test' })
    for (const state of ['member', 'deleted'] as const) {
      const res = await acceptCall(call, accepting({ hd: 'x.test' }, state))
      expect([res.statusCode, parse(res)]).toEqual([
        409,
        { error: 'already_member', message: "You're already a member." },
      ])
    }
    const blocked = await acceptCall(call, accepting({ hd: 'x.test' }, 'blocked'))
    expect([blocked.statusCode, parse(blocked)]).toEqual([409, INVALID])
    expect(invites.get).not.toHaveBeenCalled()
    const pending = await acceptCall(call, accepting({ hd: 'x.test' }, 'pending'))
    expect(pending.statusCode).toBe(200)
  })

  it('rejects a malformed body', async () => {
    const { invites, call } = withInvite()
    for (const body of [{ token: 'short' }, { token: TOKEN, more: 1 }]) {
      const res = await acceptCall(call, accepting(), body)
      expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_request'])
    }
    expect(invites.get).not.toHaveBeenCalled()
  })
})
