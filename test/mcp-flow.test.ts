import { createHash } from 'node:crypto'
import { BatchGetCommand, DeleteCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { Limits } from '../config/schema.js'
import type { Actor } from '../functions/app/actor.js'
import { createApi, type ApiDeps } from '../functions/app/api.js'
import { dynamoGrantStore } from '../functions/app/grant-store.js'
import type { IdClaims } from '../functions/app/id-token.js'
import {
  blockPut,
  dynamoMemberStore,
  statusUpdate,
  type MemberItem,
} from '../functions/app/member-store.js'
import { createGrantCheck } from '../functions/mcp/actor.js'
import { authorize } from '../functions/mcp/authorize.js'
import { register } from '../functions/mcp/clients.js'
import { mcpSiteFromSettings, type McpSite } from '../functions/mcp/context.js'
import { createPreSignInCaps, Memo } from '../functions/mcp/limits.js'
import { dynamoMcpStore } from '../functions/mcp/mcp-store.js'
import { revoke } from '../functions/mcp/revoke.js'
import { token, type TokenDeps } from '../functions/mcp/token.js'
import { memberPseudonym, verifyAccessToken, type AccessClaims } from '../functions/mcp/tokens.js'
import { hashSecret, mcpResource, REFRESH_TTL_MS, type GrantItem } from '../src/shared/mcp-oauth.js'
import { pendingRequestKey, siteCountKey } from '../src/shared/mcp-table-keys.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import {
  authCodeKey,
  grantIndexKey,
  grantKey,
  grantSlotKey,
  memberIndexKey,
  memberKey,
} from '../src/shared/table-keys.js'
import { localDate } from '../src/shared/time.js'
import { memoryTables, type Item, type MemoryTables } from './helpers/memory-tables.js'
import { testBlockedCodes } from './helpers/blocked-codes.js'

const DATA = 'data'
const MCP = 'mcp'
const KEY = 'k'.repeat(64)
const START = Date.parse('2026-12-05T10:00:00.000Z')
const SUB = '555'
const ADMIN = { email: 'ops@example.com', googleSub: '1234567890' }
const CLIENT = `dcr_${'x'.repeat(22)}`
const REDIRECT = 'https://agent.example.org/cb'
const VERIFIER = 'v'.repeat(43)
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')
const STATE = 'st-1'

const config = loadConfig('test/fixtures/deploy-mcp.json')
const settings = settingsFromConfig(config, { app: `app.${config.domain}` })
const baseSite = mcpSiteFromSettings(settings)
const RESOURCE = mcpResource(baseSite.mcpHost)

const MEMBER: MemberItem = {
  googleSub: SUB,
  email: 'ann@example.com',
  emailNorm: 'ann@example.com',
  status: 'active',
  joinedAt: '2026-11-01T00:00:00.000Z',
  via: 'invite',
  addr: 'dig',
}

const memberClaims: IdClaims = {
  sub: 'id-1',
  email: MEMBER.email,
  emailVerified: true,
  googleSub: SUB,
  hd: null,
}
const adminClaims: IdClaims = {
  sub: 'id-0',
  email: ADMIN.email,
  emailVerified: true,
  googleSub: ADMIN.googleSub,
  hd: null,
}

type Res = { statusCode?: number; body?: string; headers?: Record<string, unknown> }
const parse = (res: Res) => JSON.parse(res.body ?? '{}') as Record<string, string>

function formEvent(fields: Record<string, string>): APIGatewayProxyEventV2 {
  return {
    body: new URLSearchParams(fields).toString(),
    isBase64Encoded: false,
  } as APIGatewayProxyEventV2
}

const isGrant = (item: Item) => String(item.pk).startsWith('MCPGRANT#')
const isCode = (item: Item) => String(item.pk).startsWith('MCPCODE#')
const isSlot = (item: Item) => String(item.sk).startsWith('MCPSLOT#')

function world(limits: Partial<Limits> = {}) {
  const clock = { now: START }
  const now = () => clock.now
  const t = memoryTables()
  const { send } = t
  const site: McpSite = { ...baseSite, limits: { ...baseSite.limits, ...limits } }
  const members = dynamoMemberStore(DATA, send)
  const grants = dynamoGrantStore(DATA, send)
  const mcpStore = dynamoMcpStore(MCP, send)
  const caps = createPreSignInCaps({
    tableName: MCP,
    send,
    site,
    now,
    notify: () => Promise.resolve(),
    memo: new Memo(now),
  })
  const tokenDeps: TokenDeps = {
    site,
    tableName: DATA,
    send,
    caps,
    grants,
    members,
    loadTokenKey: () => Promise.resolve(KEY),
    now,
  }
  const api = createApi({
    links: {},
    quota: {},
    readDays: () => Promise.resolve([]),
    checkLink: () => Promise.resolve(undefined),
    blocklist: {},
    blockedCodes: testBlockedCodes,
    startJob: () => Promise.resolve(undefined),
    requests: {},
    messages: {},
    invites: { listByInviter: () => Promise.resolve({ invites: [] }) },
    members,
    tableName: DATA,
    send,
    mcpTableName: MCP,
    grants,
    mailer: {},
    loadAddressKey: () => Promise.resolve('k'),
    admin: ADMIN,
    settings,
    domain: settings.domain,
    maxRedirectHops: 5,
    timeZone: site.timeZone,
    now,
  } as unknown as ApiDeps)

  t.put(DATA, {
    ...memberKey(SUB),
    ...memberIndexKey('active', MEMBER.joinedAt, SUB),
    ...MEMBER,
  })

  const member = async () => (await members.get(SUB)) as MemberItem

  async function memberActor(over: Partial<Actor> = {}): Promise<Actor> {
    return {
      claims: memberClaims,
      googleSub: SUB,
      emailNorm: MEMBER.emailNorm,
      isAdmin: false,
      state: 'member',
      member: await member(),
      ...over,
    }
  }
  const adminActor: Actor = {
    claims: adminClaims,
    googleSub: ADMIN.googleSub,
    emailNorm: ADMIN.email,
    isAdmin: true,
    state: 'member',
  }

  async function startSignIn(clientId = CLIENT) {
    return await authorize(
      {
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_challenge: CHALLENGE,
        code_challenge_method: 'S256',
        state: STATE,
        resource: RESOURCE,
        scope: 'links',
      },
      {
        site,
        store: {
          getClient: (id: string) =>
            Promise.resolve({
              clientId: id,
              clientName: 'Agent',
              redirectUris: [REDIRECT],
              createdAt: new Date(START).toISOString(),
              expiresAt: START + 86_400_000,
            }),
          touchClient: () => Promise.resolve(),
          putPending: (request) => mcpStore.putPending(request),
        },
        caps,
        fetchClientDoc: () => Promise.reject(new Error('no client documents here')),
        now,
      },
    )
  }

  async function requestId(clientId = CLIENT): Promise<string> {
    const res = await startSignIn(clientId)
    expect(res.statusCode).toBe(302)
    const location = String(res.headers?.location)
    return new URL(location).searchParams.get('request') ?? ''
  }

  const consent = async (id: string, method = 'POST', body: unknown = { approve: true }) =>
    await api({
      method,
      path: `/api/connect/${id}`,
      query: {},
      body: method === 'POST' ? body : undefined,
      claims: memberClaims,
      actor: await memberActor(),
    })

  const admin = (method: string, path: string, body?: unknown) =>
    api({ method, path, query: {}, body, claims: adminClaims, actor: adminActor })

  const codeOf = (res: Res) => new URL(parse(res).redirectTo ?? '').searchParams.get('code') ?? ''

  const exchange = (code: string) =>
    token(
      formEvent({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        client_id: CLIENT,
        code_verifier: VERIFIER,
        resource: RESOURCE,
      }),
      tokenDeps,
    )

  const refresh = (refreshToken: string, clientId = CLIENT) =>
    token(
      formEvent({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }),
      tokenDeps,
    )

  async function connected() {
    const id = await requestId()
    const approved = await consent(id)
    expect(approved.statusCode).toBe(200)
    const code = codeOf(approved)
    const tokens = await exchange(code)
    expect(tokens.statusCode).toBe(200)
    const body = parse(tokens)
    const grantId = body.refresh_token?.split('.')[0] ?? ''
    return { code, grantId, access: body.access_token ?? '', refresh: body.refresh_token ?? '' }
  }

  // The first half of a block: status, fence and block records, before any cleanup.
  async function blockRecords() {
    const iso = new Date(clock.now).toISOString()
    const fields = { googleSub: SUB, emailNorm: MEMBER.emailNorm, createdAt: iso }
    await send(
      new TransactWriteCommand({
        TransactItems: [
          statusUpdate(DATA, SUB, ['active'], 'blocked', iso),
          blockPut(DATA, { kind: 'sub', ...fields }),
          blockPut(DATA, { kind: 'email', ...fields }),
        ],
      }),
    )
  }

  function seedGrant(
    grantId: string,
    clientId: string,
    slot: number,
    over: Partial<GrantItem> = {},
  ) {
    const createdAt = '2026-12-01T00:00:00.000Z'
    const expiresAt = clock.now + REFRESH_TTL_MS
    t.put(DATA, {
      ...grantKey(grantId),
      ...grantIndexKey(SUB, createdAt, grantId),
      grantId,
      googleSub: SUB,
      clientId,
      clientName: 'Other',
      clientDomain: 'other.example.org',
      slot,
      createdAt,
      refreshGen: 1,
      refreshHash: hashSecret(`secret-${grantId}`),
      expiresAt,
      ttl: Math.ceil(expiresAt / 1000),
      ...over,
    })
    t.put(DATA, { ...grantSlotKey(SUB, slot), grantId, clientId })
  }

  const grantCheck = () => {
    const check = createGrantCheck({ grants, members, now })
    return (claims: AccessClaims) => check(claims, KEY)
  }
  const claimsOf = (access: string) =>
    verifyAccessToken(
      access,
      KEY,
      { issuer: `https://${baseSite.mcpHost}`, audience: RESOURCE },
      clock.now,
    )

  return {
    t,
    clock,
    site,
    caps,
    tokenDeps,
    members,
    grants,
    mcpStore,
    member,
    memberActor,
    api,
    admin,
    startSignIn,
    requestId,
    consent,
    codeOf,
    exchange,
    refresh,
    connected,
    blockRecords,
    seedGrant,
    grantCheck,
    claimsOf,
  }
}

const grantItems = (t: MemoryTables) => t.items(DATA).filter(isGrant)

const isConsentTransaction = (command: unknown) =>
  command instanceof TransactWriteCommand &&
  command.input.TransactItems?.[0]?.Delete?.TableName === MCP

const isActivation = (command: unknown) =>
  command instanceof TransactWriteCommand &&
  String(command.input.TransactItems?.[0]?.Update?.Key?.pk).startsWith('MCPGRANT#')

afterEach(() => {
  vi.restoreAllMocks()
})

describe('MCP sign-in flow against a stateful table', () => {
  it('1. authorize, consent, exchange and refresh each read what the step before wrote', async () => {
    const w = world()
    const id = await w.requestId()
    const pending = w.t.get(MCP, pendingRequestKey(id))
    expect(pending).toMatchObject({
      requestId: id,
      clientId: CLIENT,
      clientName: 'Agent',
      clientDomain: 'agent.example.org',
      redirectUri: REDIRECT,
      codeChallenge: CHALLENGE,
      state: STATE,
      resource: RESOURCE,
    })

    const shown = await w.consent(id, 'GET')
    expect(shown.statusCode).toBe(200)
    expect(parse(shown)).toMatchObject({
      clientName: 'Agent',
      clientDomain: 'agent.example.org',
    })

    const approved = await w.consent(id)
    expect(approved.statusCode).toBe(200)
    const redirectTo = new URL(parse(approved).redirectTo ?? '')
    expect(`${redirectTo.origin}${redirectTo.pathname}`).toBe(REDIRECT)
    expect(redirectTo.searchParams.get('state')).toBe(STATE)
    const code = redirectTo.searchParams.get('code') ?? ''
    expect(w.t.get(MCP, pendingRequestKey(id))).toBeUndefined()

    const codeItem = w.t.get(DATA, authCodeKey(hashSecret(code)))
    expect(codeItem).toMatchObject({
      googleSub: SUB,
      clientId: CLIENT,
      redirectUri: REDIRECT,
      codeChallenge: CHALLENGE,
      resource: RESOURCE,
    })
    const grantId = String(codeItem?.grantId)
    const unexchanged = w.t.get(DATA, grantKey(grantId))
    expect(unexchanged).toMatchObject({ googleSub: SUB, clientId: CLIENT, slot: 0, refreshGen: 0 })
    expect(unexchanged?.refreshHash).toBeUndefined()
    expect(w.t.get(DATA, grantSlotKey(SUB, 0))).toEqual({ ...grantSlotKey(SUB, 0), grantId })

    const tokens = await w.exchange(code)
    expect(tokens.statusCode).toBe(200)
    const issued = parse(tokens)
    expect(w.claimsOf(issued.access_token ?? '')).toMatchObject({
      grant_id: grantId,
      sub: memberPseudonym(KEY, SUB),
    })
    const [, secret] = (issued.refresh_token ?? '').split('.')
    expect(w.t.get(DATA, authCodeKey(hashSecret(code)))).toBeUndefined()
    expect(w.t.get(DATA, grantKey(grantId))).toMatchObject({
      refreshHash: hashSecret(secret ?? ''),
      refreshGen: 1,
    })
    expect(await w.grants.listForMember(SUB, w.clock.now, MEMBER)).toHaveLength(1)

    w.clock.now += 60_000
    const refreshed = await w.refresh(issued.refresh_token ?? '')
    expect(refreshed.statusCode).toBe(200)
    const [, next] = (parse(refreshed).refresh_token ?? '').split('.')
    expect(w.t.get(DATA, grantKey(grantId))).toMatchObject({
      refreshHash: hashSecret(next ?? ''),
      refreshGen: 2,
      pastRefreshHashes: [hashSecret(secret ?? '')],
    })
    expect(await w.grantCheck()(w.claimsOf(parse(refreshed).access_token ?? '')!)).toMatchObject({
      googleSub: SUB,
      grantId,
    })
  })

  it('2. two concurrent approvals of one request: one code, one 404, one grant', async () => {
    const w = world()
    const id = await w.requestId()
    const results = await Promise.all([w.consent(id), w.consent(id)])
    const statuses = results.map((r) => r.statusCode).sort()
    expect(statuses).toEqual([200, 404])
    const lost = results.find((r) => r.statusCode === 404)
    expect(parse(lost ?? {}).error).toBe('request_not_found')
    const won = results.find((r) => r.statusCode === 200)
    expect(w.codeOf(won ?? {})).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(grantItems(w.t)).toHaveLength(1)
    expect(w.t.items(DATA).filter(isCode)).toHaveLength(1)
  })

  it('3. a block racing consent or the exchange refuses the grant', async () => {
    // Blocked between consent's read phase and its transaction.
    const first = world()
    const id = await first.requestId()
    first.t.state.hook = async (command) => {
      if (!isConsentTransaction(command)) return undefined
      first.t.state.hook = undefined
      await first.blockRecords()
      return undefined
    }
    const refused = await first.consent(id)
    expect(refused.statusCode).toBe(403)
    expect(parse(refused).error).toBe('not_approved')
    expect(grantItems(first.t)).toHaveLength(0)
    expect(first.t.items(DATA).filter(isCode)).toHaveLength(0)

    // Blocked after consent, before the code exchange.
    const second = world()
    const approved = await second.consent(await second.requestId())
    expect(approved.statusCode).toBe(200)
    const blocked = await second.admin('POST', `/api/admin/members/${SUB}/block`, {})
    expect(blocked.statusCode).toBe(200)
    const exchanged = await second.exchange(second.codeOf(approved))
    expect(exchanged.statusCode).toBe(400)
    expect(parse(exchanged)).toEqual({ error: 'invalid_grant' })
    expect(parse(exchanged).access_token).toBeUndefined()
    expect(grantItems(second.t).filter((g) => g.refreshHash !== undefined)).toHaveLength(0)
    expect(await second.grants.listForMember(SUB, second.clock.now, MEMBER)).toEqual([])

    // Blocked between the exchange's member read and its transaction.
    const third = world()
    const approvedThird = await third.consent(await third.requestId())
    third.t.state.hook = async (command) => {
      if (!isActivation(command)) return undefined
      third.t.state.hook = undefined
      await third.blockRecords()
      return undefined
    }
    const raced = await third.exchange(third.codeOf(approvedThird))
    expect(raced.statusCode).toBe(400)
    expect(parse(raced)).toEqual({ error: 'invalid_grant' })
    const reasons = third.t.cancellations.at(-1) ?? []
    expect(reasons[0]).toBe('None')
    expect(reasons[1]).toBe('ConditionalCheckFailed')
    const grants = grantItems(third.t)
    expect(grants).toHaveLength(1)
    expect(grants[0]?.refreshHash).toBeUndefined()
  })

  it('4. a replayed code is refused and leaves the grant unchanged', async () => {
    const w = world()
    const { code, grantId } = await w.connected()
    const before = w.t.get(DATA, grantKey(grantId))
    const replay = await w.exchange(code)
    expect(replay.statusCode).toBe(400)
    expect(parse(replay)).toEqual({ error: 'invalid_grant' })
    expect(w.t.get(DATA, grantKey(grantId))).toEqual(before)
  })

  it('5. a replayed old refresh token ends the grant', async () => {
    const w = world()
    const { grantId, refresh: s1 } = await w.connected()
    const s2 = parse(await w.refresh(s1)).refresh_token ?? ''
    const s3res = await w.refresh(s2)
    expect(s3res.statusCode).toBe(200)
    const s3 = parse(s3res).refresh_token ?? ''
    w.clock.now += 10_001
    const replay = await w.refresh(s1)
    expect(replay.statusCode).toBe(400)
    expect(parse(replay)).toEqual({ error: 'invalid_grant' })
    expect(w.t.get(DATA, grantKey(grantId))).toBeUndefined()
    const later = await w.refresh(s3)
    expect(later.statusCode).toBe(400)
  })

  it('6. unblock waits until a failed cleanup succeeds', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const w = world()
    const { grantId, access } = await w.connected()
    const claims = w.claimsOf(access)!
    let failing = true
    let attempts = 0
    w.t.state.hook = (command) => {
      if (
        failing &&
        command instanceof DeleteCommand &&
        command.input.Key?.pk === grantKey(grantId).pk
      ) {
        attempts++
        throw new Error('delete failed')
      }
      return undefined
    }

    const blocked = await w.admin('POST', `/api/admin/members/${SUB}/block`, {})
    expect(blocked.statusCode).toBe(200)
    expect(attempts).toBeGreaterThanOrEqual(2)
    expect((await w.member()).status).toBe('blocked')

    attempts = 0
    const firstUnblock = await w.admin('POST', `/api/admin/members/${SUB}/unblock`)
    expect(firstUnblock.statusCode).toBe(503)
    expect(attempts).toBeGreaterThanOrEqual(2)
    expect((await w.member()).status).toBe('blocked')
    expect(w.t.get(DATA, grantKey(grantId))).toBeDefined()

    failing = false
    const secondUnblock = await w.admin('POST', `/api/admin/members/${SUB}/unblock`)
    expect(secondUnblock.statusCode).toBe(200)
    expect((await w.member()).status).toBe('active')
    expect(grantItems(w.t)).toHaveLength(0)
    expect(w.t.items(DATA).filter(isSlot)).toHaveLength(0)
    expect(await w.grantCheck()(claims)).toBeUndefined()
  })

  it('7. a grant left over from before a self-delete stays refused after restore', async () => {
    const w = world()
    const { grantId, access, refresh: rt } = await w.connected()
    const claims = w.claimsOf(access)!
    const leftover = w.t.get(DATA, grantKey(grantId)) ?? {}

    w.clock.now += 60_000
    const deleted = await w.api({
      method: 'DELETE',
      path: '/api/account',
      query: {},
      body: undefined,
      claims: memberClaims,
      actor: await w.memberActor(),
    })
    expect(deleted.statusCode).toBe(200)

    w.clock.now += 60_000
    const restored = await w.api({
      method: 'POST',
      path: '/api/account/restore',
      query: {},
      body: undefined,
      claims: memberClaims,
      actor: await w.memberActor({
        state: 'deleted',
        restoreUntil: w.clock.now + 86_400_000,
      }),
    })
    expect(restored.statusCode).toBe(200)
    const member = await w.member()
    expect(member.status).toBe('active')

    w.t.put(DATA, leftover)
    expect(w.t.get(DATA, grantKey(grantId))).toBeDefined()
    expect(await w.grantCheck()(claims)).toBeUndefined()
    expect(await w.grants.listForMember(SUB, w.clock.now, member)).toEqual([])
    const refused = await w.refresh(rt)
    expect(refused.statusCode).toBe(400)
    expect(parse(refused)).toEqual({ error: 'invalid_grant' })
  })

  describe('8. warm pre-sign-in caps refuse without writing', () => {
    const CAP = 3

    async function refusedQuietly(
      w: ReturnType<typeof world>,
      refusal: Res,
      more: () => Promise<Res>,
      followUps = 5,
    ) {
      expect(refusal.statusCode).toBe(429)
      const writes = w.t.state.writes
      const sent = w.t.log.length
      for (let i = 0; i < followUps; i++) {
        const res = await more()
        expect(res.statusCode).toBe(429)
        expect(res.body).toBe(refusal.body)
      }
      expect(w.t.state.writes).toBe(writes)
      expect(w.t.log.length).toBe(sent)
    }

    it('AUTHORIZE', async () => {
      const w = world({ mcpAuthorizeRequestsPerDay: CAP })
      for (let i = 0; i < CAP; i++) expect((await w.startSignIn()).statusCode).toBe(302)
      await refusedQuietly(w, await w.startSignIn(), () => w.startSignIn())
    })

    it('REGISTER', async () => {
      const w = world({ mcpRegistrationsPerDay: CAP })
      const deps = { store: w.mcpStore, caps: w.caps, now: () => w.clock.now }
      const event = {
        body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Agent' }),
        isBase64Encoded: false,
      } as APIGatewayProxyEventV2
      for (let i = 0; i < CAP; i++) expect((await register(event, deps)).statusCode).toBe(201)
      await refusedQuietly(w, await register(event, deps), () => register(event, deps))
    })

    it('TOKEN, counted only for real codes', async () => {
      const w = world({ mcpTokenRequestsPerDay: CAP })
      const counterKey = siteCountKey(localDate(w.clock.now, w.site.timeZone), 'TOKEN')
      for (let i = 0; i < CAP + 2; i++) {
        expect((await w.exchange('b'.repeat(43))).statusCode).toBe(400)
      }
      expect(w.t.get(MCP, counterKey)).toBeUndefined()
      for (let i = 0; i < CAP; i++) await w.connected()
      const approved = await w.consent(await w.requestId())
      expect((await w.exchange(w.codeOf(approved))).statusCode).toBe(429)
    })

    it('per grant per hour for refresh, while a revoke still goes through', async () => {
      const w = world({ mcpTokenRequestsPerGrantPerHour: CAP })
      let { refresh: rt } = await w.connected()
      for (let i = 1; i < CAP; i++) {
        const res = await w.refresh(rt)
        expect(res.statusCode).toBe(200)
        rt = parse(res).refresh_token ?? ''
      }
      const refusal = await w.refresh(rt)
      const counterKey = siteCountKey(localDate(w.clock.now, w.site.timeZone), 'TOKEN')
      const counter = w.t.get(MCP, counterKey)
      await refusedQuietly(w, refusal, () => w.refresh(rt))
      expect(w.t.get(MCP, counterKey)).toEqual(counter)
      const revoked = await revoke(formEvent({ token: rt, client_id: CLIENT }), w.tokenDeps)
      expect(revoked.statusCode).toBe(200)
      expect(grantItems(w.t)).toHaveLength(0)
      expect(w.t.get(MCP, counterKey)).toEqual(counter)
    })
  })

  it('9. a refresh between consent read and transaction: retried, one slot, one grant', async () => {
    const w = world()
    const old = 'O'.repeat(22)
    const secret = 's'.repeat(43)
    w.seedGrant('A'.repeat(22), 'client-a', 0)
    w.seedGrant(old, CLIENT, 1, { refreshHash: hashSecret(secret) })
    w.seedGrant('B'.repeat(22), 'client-b', 2)
    expect(w.site.limits.mcpConnectionsPerMember).toBe(3)
    const id = await w.requestId()

    let refreshed: Res | undefined
    w.t.state.hook = async (command) => {
      if (!isConsentTransaction(command)) return undefined
      w.t.state.hook = undefined
      refreshed = await w.refresh(`${old}.${secret}`)
      return undefined
    }
    const approved = await w.consent(id)
    expect(refreshed?.statusCode).toBe(200)
    expect(approved.statusCode).toBe(200)
    expect(w.t.cancellations).toHaveLength(1)
    expect(w.t.cancellations[0]?.[7]).toBe('ConditionalCheckFailed')

    const code = w.codeOf(approved)
    expect((await w.exchange(code)).statusCode).toBe(200)
    const mine = grantItems(w.t).filter((g) => g.clientId === CLIENT)
    expect(mine).toHaveLength(1)
    const fresh = String(mine[0]?.grantId)
    expect(fresh).not.toBe(old)
    expect(mine[0]?.refreshHash).toBeDefined()
    expect(w.t.get(DATA, grantKey(old))).toBeUndefined()
    const slots = w.t.items(DATA).filter(isSlot)
    expect(slots.filter((s) => s.grantId === fresh)).toHaveLength(1)
    expect(slots.filter((s) => s.grantId === old)).toHaveLength(0)
    expect(slots).toHaveLength(3)
  })

  it('11. a disconnect between two approvals of one app leaves it one slot', async () => {
    const w = world()
    const other = 'A'.repeat(22)
    w.seedGrant(other, 'client-a', 0)
    const first = await w.requestId()
    const second = await w.requestId()

    let secondApproval: Res | undefined
    w.t.state.hook = async (command) => {
      if (!isConsentTransaction(command)) return undefined
      w.t.state.hook = undefined
      await dynamoGrantStore(DATA, w.t.send).revoke(other, SUB)
      secondApproval = await w.consent(second)
      return undefined
    }
    const firstApproval = await w.consent(first)
    expect(secondApproval?.statusCode).toBe(200)
    expect(firstApproval.statusCode).toBe(200)
    expect(w.t.cancellations[0]?.[7]).toBe('ConditionalCheckFailed')

    const mine = grantItems(w.t).filter((g) => g.clientId === CLIENT)
    expect(mine).toHaveLength(1)
    expect(w.t.items(DATA).filter(isSlot)).toHaveLength(1)
  })

  it('10. a partly unprocessed batch read still counts every live grant', async () => {
    const w = world()
    const ids = ['A', 'B', 'C'].map((c) => c.repeat(22))
    ids.forEach((grantId, slot) => w.seedGrant(grantId, `client-${slot}`, slot))
    const id = await w.requestId()

    w.t.state.hook = (command) => {
      if (!(command instanceof BatchGetCommand)) return undefined
      w.t.state.hook = undefined
      return {
        Responses: { [DATA]: [w.t.get(DATA, grantKey(ids[0] ?? '')) ?? {}] },
        UnprocessedKeys: {
          [DATA]: { Keys: ids.slice(1).map((grantId) => ({ ...grantKey(grantId) })) },
        },
      }
    }
    const res = await w.consent(id)
    expect(res.statusCode).toBe(409)
    expect(parse(res).error).toBe('connection_limit')
    expect(w.t.log.filter((c) => c instanceof BatchGetCommand)).toHaveLength(2)
    expect(w.t.log.some((c) => c instanceof TransactWriteCommand)).toBe(false)
    expect(grantItems(w.t)).toHaveLength(3)
  })

  it('the fake refuses an expression it does not implement', async () => {
    const t = memoryTables()
    await expect(
      t.send(
        new DeleteCommand({
          TableName: DATA,
          Key: { pk: 'x', sk: 'y' },
          ConditionExpression: 'size(pk) > :n',
          ExpressionAttributeValues: { ':n': 1 },
        }),
      ),
    ).rejects.toThrow('unsupported expression: size(pk) > :n')
  })
})
