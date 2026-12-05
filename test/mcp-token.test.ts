import { createHash } from 'node:crypto'
import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import type {
  DeleteCommand,
  GetCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import { memberUnchangedCheck } from '../functions/app/grant-store.js'
import type { DocCommand, DocOutput } from '../functions/app/dynamo.js'
import type { MemberItem } from '../functions/app/member-store.js'
import type { McpSite } from '../functions/mcp/context.js'
import { createPreSignInCaps, Memo, type CapResult } from '../functions/mcp/limits.js'
import { token, type TokenDeps } from '../functions/mcp/token.js'
import {
  accessTokenId,
  deriveNextSecret,
  memberPseudonym,
  parseRefreshToken,
  verifyAccessToken,
} from '../functions/mcp/tokens.js'
import { hashSecret, type AuthCode, type GrantItem } from '../src/shared/mcp-oauth.js'
import { authCodeKey, blockByEmailKey, blockBySubKey, grantKey } from '../src/shared/table-keys.js'

const NOW = Date.UTC(2026, 11, 5, 10, 0, 0)
const TABLE = 'data'
const KEY = 'k'.repeat(32)
const CODE = 'c'.repeat(43)
const VERIFIER = 'v'.repeat(43)
const GRANT_ID = 'G'.repeat(22)
const CLIENT_ID = `dcr_${'a'.repeat(22)}`
const REDIRECT = 'https://app.example.org/cb'
const RESOURCE = 'https://mcp.example.com/mcp'
const EXPECTED = { issuer: 'https://mcp.example.com', audience: RESOURCE }
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')
const GOOGLE_ID = '109876543210987654321'

function expectNoGoogleId(access: string) {
  expect(access).not.toContain(GOOGLE_ID)
  for (const part of access.split('.')) {
    expect(Buffer.from(part, 'base64url').toString('utf8')).not.toContain(GOOGLE_ID)
  }
}

const site = { mcpHost: 'mcp.example.com', appOrigin: 'https://app.example.com' } as McpSite

const codeItem = (overrides: Partial<AuthCode> = {}): AuthCode => ({
  grantId: GRANT_ID,
  googleSub: '42',
  clientId: CLIENT_ID,
  redirectUri: REDIRECT,
  codeChallenge: CHALLENGE,
  resource: RESOURCE,
  expiresAt: NOW + 60_000,
  ...overrides,
})

const activeMember = (overrides: Partial<MemberItem> = {}): MemberItem =>
  ({
    googleSub: '42',
    email: 'ann@example.com',
    emailNorm: 'ann@example.com',
    status: 'active',
    joinedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }) as MemberItem

const conflict = () => new ConditionalCheckFailedException({ message: 'no', $metadata: {} })

const cancelled = (codes: string[]) =>
  new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  })

interface Options {
  code?: AuthCode | 'missing'
  member?: MemberItem | undefined
  transact?: Error
}

function deps(options: Options = {}) {
  const sent: DocCommand[] = []
  let stored: AuthCode | undefined =
    options.code === 'missing' ? undefined : (options.code ?? codeItem())
  let failure = options.transact
  const send = vi.fn((command: DocCommand): Promise<DocOutput> => {
    sent.push(command)
    const name = command.constructor.name
    if (name === 'GetCommand') return Promise.resolve({ Item: stored && { ...stored } })
    if (name === 'DeleteCommand') {
      if (!stored) return Promise.reject(conflict())
      stored = undefined
      return Promise.resolve({})
    }
    if (name === 'TransactWriteCommand') {
      if (failure) {
        const error = failure
        failure = undefined
        return Promise.reject(error)
      }
      if (!stored)
        return Promise.reject(cancelled(['None', 'None', 'None', 'None', 'ConditionalCheckFailed']))
      stored = undefined
      return Promise.resolve({})
    }
    return Promise.reject(new Error(`unexpected ${name}`))
  })
  const member = 'member' in options ? options.member : activeMember()
  const membersGet = vi.fn(() => Promise.resolve(member))
  const capSite = vi.fn((): Promise<CapResult> => Promise.resolve({ ok: true }))
  const grantHour = vi.fn((): Promise<CapResult> => Promise.resolve({ ok: true }))
  const value: TokenDeps = {
    site,
    tableName: TABLE,
    send,
    caps: { site: capSite, grantHour, warm: () => undefined },
    grants: { get: vi.fn(), revoke: vi.fn() },
    members: { get: membersGet },
    loadTokenKey: () => Promise.resolve(KEY),
    now: () => NOW,
  }
  const ofType = <T>(name: string) => sent.filter((c) => c.constructor.name === name) as T[]
  return {
    value,
    send,
    capSite,
    grantHour,
    membersGet,
    gets: () => ofType<GetCommand>('GetCommand'),
    deletes: () => ofType<DeleteCommand>('DeleteCommand'),
    transactions: () => ofType<TransactWriteCommand>('TransactWriteCommand'),
  }
}

function form(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const fields: Record<string, string | undefined> = {
    grant_type: 'authorization_code',
    code: CODE,
    redirect_uri: REDIRECT,
    client_id: CLIENT_ID,
    code_verifier: VERIFIER,
    ...overrides,
  }
  return Object.fromEntries(
    Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
}

function event(fields: Record<string, string> | string): APIGatewayProxyEventV2 {
  const body = typeof fields === 'string' ? fields : new URLSearchParams(fields).toString()
  return { body, isBase64Encoded: false } as unknown as APIGatewayProxyEventV2
}

const body = (result: { body?: string }) =>
  JSON.parse(result.body ?? '{}') as Record<string, unknown>

async function expectInvalidGrant(result: Promise<{ statusCode?: number; body?: string }>) {
  const r = await result
  expect(r.statusCode).toBe(400)
  expect(body(r).error).toBe('invalid_grant')
}

describe('token: authorization_code', () => {
  it('issues a token for a 512-character client id and refuses 513', async () => {
    const clientId = `https://app.example.org/${'c'.repeat(512 - 24)}`
    const d = deps({ code: codeItem({ clientId }) })
    const ok = await token(event(form({ client_id: clientId })), d.value)
    expect(ok.statusCode).toBe(200)
    const access = body(ok).access_token as string
    expect(access.length).toBeLessThan(2048)
    expect(verifyAccessToken(access, KEY, EXPECTED, NOW)?.client_id).toBe(clientId)
    const long = await token(event(form({ client_id: `${clientId}c` })), deps().value)
    expect(long.statusCode).toBe(400)
  })

  it('signs a pseudonym, never the Google account ID, into the access token', async () => {
    const d = deps({
      code: codeItem({ googleSub: GOOGLE_ID }),
      member: activeMember({ googleSub: GOOGLE_ID }),
    })
    const access = body(await token(event(form()), d.value)).access_token as string
    expectNoGoogleId(access)
    expect(verifyAccessToken(access, KEY, EXPECTED, NOW)?.sub).toBe(memberPseudonym(KEY, GOOGLE_ID))
  })

  it('consumes the code and returns access and refresh tokens', async () => {
    const d = deps()
    const result = await token(event(form({ resource: RESOURCE })), d.value)
    expect(result.statusCode).toBe(200)
    expect(result.headers?.['cache-control']).toBe('no-store')
    const out = body(result)
    expect(out.token_type).toBe('Bearer')
    expect(out.expires_in).toBe(3600)
    expect(out.scope).toBe('links')
    const refresh = parseRefreshToken(out.refresh_token as string)
    expect(refresh?.grantId).toBe(GRANT_ID)
    const claims = verifyAccessToken(out.access_token as string, KEY, EXPECTED, NOW)
    expect(claims).toEqual({
      iss: 'https://mcp.example.com',
      sub: memberPseudonym(KEY, '42'),
      aud: RESOURCE,
      exp: NOW / 1000 + 3600,
      iat: NOW / 1000,
      jti: accessTokenId(KEY, GRANT_ID, 1),
      client_id: CLIENT_ID,
      grant_id: GRANT_ID,
    })

    const read = d.gets()[0]!.input
    expect(read.Key).toEqual(authCodeKey(hashSecret(CODE)))
    expect(read.ConsistentRead).toBe(true)
    expect(d.deletes()).toHaveLength(0)
    const del = d.transactions()[0]!.input.TransactItems![4]!.Delete!
    expect(del.Key).toEqual(authCodeKey(hashSecret(CODE)))
    expect(del.ConditionExpression).toBe('attribute_exists(pk)')
    expect(d.capSite).toHaveBeenCalledWith('TOKEN')
    expect(d.grantHour).toHaveBeenCalledWith(GRANT_ID)
    expect(d.membersGet).toHaveBeenCalledWith('42')

    const update = d.transactions()[0]!.input.TransactItems![0]!.Update!
    const values = update.ExpressionAttributeValues!
    expect(values[':h']).toBe(hashSecret(refresh!.secret))
    expect(values[':now']).toBe(NOW)
    expect(values[':none']).toEqual([])
    expect(values[':exp']).toBe(NOW + 30 * 86_400_000)
    expect(values[':ttl']).toBe(Math.ceil((NOW + 30 * 86_400_000) / 1000))
  })

  it.each([
    ['wrong verifier', form({ code_verifier: 'w'.repeat(43) })],
    ['wrong redirect_uri', form({ redirect_uri: 'https://app.example.org/other' })],
    ['other client_id', form({ client_id: `dcr_${'b'.repeat(22)}` })],
  ])('refuses a %s with one read, no count and the code kept', async (_name, fields) => {
    const d = deps()
    await expectInvalidGrant(token(event(fields), d.value))
    expect(d.send).toHaveBeenCalledTimes(1)
    expect(d.deletes()).toHaveLength(0)
    expect(d.transactions()).toHaveLength(0)
    expect(d.capSite).not.toHaveBeenCalled()
    expect(d.grantHour).not.toHaveBeenCalled()
    expect((await token(event(form()), d.value)).statusCode).toBe(200)
  })

  it('refuses an expired code with one read, no write and no count', async () => {
    const d = deps({ code: codeItem({ expiresAt: NOW }) })
    await expectInvalidGrant(token(event(form()), d.value))
    expect(d.send).toHaveBeenCalledTimes(1)
    expect(d.gets()).toHaveLength(1)
    expect(d.capSite).not.toHaveBeenCalled()
    expect(d.grantHour).not.toHaveBeenCalled()
  })

  it('refuses an unknown code with one read, no delete and no count', async () => {
    const d = deps({ code: 'missing' })
    await expectInvalidGrant(token(event(form()), d.value))
    expect(d.send).toHaveBeenCalledTimes(1)
    expect(d.gets()).toHaveLength(1)
    expect(d.deletes()).toHaveLength(0)
    expect(d.capSite).not.toHaveBeenCalled()
    expect(d.grantHour).not.toHaveBeenCalled()
  })

  it('lets exactly one of two parallel exchanges of one code through', async () => {
    const d = deps()
    const results = await Promise.all([
      token(event(form()), d.value),
      token(event(form()), d.value),
    ])
    const codes = results.map((r) => r.statusCode).sort()
    expect(codes).toEqual([200, 400])
    expect(body(results.find((r) => r.statusCode === 400)!).error).toBe('invalid_grant')
    expect(d.deletes()).toHaveLength(0)
  })

  it('activates the grant and deletes the code in one transaction of five items', async () => {
    const d = deps()
    await token(event(form()), d.value)
    const member = activeMember()
    expect(d.transactions()).toHaveLength(1)
    const items = d.transactions()[0]!.input.TransactItems!
    expect(items).toHaveLength(5)
    const update = items[0]!.Update!
    expect(update.Key).toEqual(grantKey(GRANT_ID))
    expect(update.ConditionExpression).toContain('#ca >= :joined')
    expect(update.ConditionExpression).not.toContain(':fence')
    expect(update.ExpressionAttributeValues![':joined']).toBe(member.joinedAt)
    expect(update.ExpressionAttributeValues![':s']).toBe('42')
    expect(items[1]).toEqual(memberUnchangedCheck(TABLE, member))
    expect(items[2]!.ConditionCheck).toMatchObject({
      Key: blockBySubKey('42'),
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(items[3]!.ConditionCheck).toMatchObject({
      Key: blockByEmailKey('ann@example.com'),
      ConditionExpression: 'attribute_not_exists(pk)',
    })
  })

  it('adds the fence condition when the member has mcpFenceAt', async () => {
    const fenced = activeMember({ mcpFenceAt: '2026-06-01T00:00:00.000Z' })
    const d = deps({ member: fenced })
    await token(event(form()), d.value)
    const items = d.transactions()[0]!.input.TransactItems!
    const update = items[0]!.Update!
    expect(update.ConditionExpression).toContain('#ca >= :joined')
    expect(update.ConditionExpression).toContain('#ca > :fence')
    expect(update.ExpressionAttributeValues![':fence']).toBe(fenced.mcpFenceAt)
    expect(items[1]).toEqual(memberUnchangedCheck(TABLE, fenced))
  })

  it('names every attribute through an alias in the activation item', async () => {
    const d = deps()
    await token(event(form()), d.value)
    const update = d.transactions()[0]!.input.TransactItems![0]!.Update!
    const allowed = new Set(['SET', 'AND', 'attribute_not_exists'])
    for (const expression of [update.UpdateExpression!, update.ConditionExpression!]) {
      const bare = expression
        .replace(/[:#][A-Za-z0-9_]+/g, '')
        .match(/[A-Za-z_]+/g)
        ?.filter((word) => !allowed.has(word))
      expect(bare ?? []).toEqual([])
    }
  })

  it.each([
    ['blocked', activeMember({ status: 'blocked' })],
    ['missing', undefined],
  ])('refuses a %s member without a transaction', async (_name, member) => {
    const d = deps({ member })
    await expectInvalidGrant(token(event(form()), d.value))
    expect(d.transactions()).toHaveLength(0)
  })

  it.each([
    ['fenced grant', ['ConditionalCheckFailed', 'None', 'None', 'None', 'None']],
    ['member changed', ['None', 'ConditionalCheckFailed', 'None', 'None', 'None']],
    ['code already used', ['None', 'None', 'None', 'None', 'ConditionalCheckFailed']],
  ])('refuses a %s at activation with no tokens', async (_name, codes) => {
    const d = deps({ transact: cancelled(codes) })
    const result = await token(event(form()), d.value)
    expect(result.statusCode).toBe(400)
    const out = body(result)
    expect(out.error).toBe('invalid_grant')
    expect(out.access_token).toBeUndefined()
    expect(out.refresh_token).toBeUndefined()
  })

  it.each([0, 1, 2, 3, 4])(
    'answers 503 when the transaction is throttled at item %i',
    async (i) => {
      const codes = ['None', 'None', 'None', 'None', 'None']
      codes[i] = 'ThrottlingError'
      const d = deps({ transact: cancelled(codes) })
      const result = await token(event(form()), d.value)
      expect(result.statusCode).toBe(503)
      expect(body(result)).toEqual({
        error: 'temporarily_unavailable',
        error_description: 'Busy, try later.',
      })
      expect((await token(event(form()), d.value)).statusCode).toBe(200)
    },
  )

  it('answers 503 on a transaction conflict and keeps the code usable', async () => {
    const d = deps({ transact: cancelled(['TransactionConflict', 'None', 'None', 'None', 'None']) })
    expect((await token(event(form()), d.value)).statusCode).toBe(503)
    expect((await token(event(form()), d.value)).statusCode).toBe(200)
  })

  it('keeps the code usable when the token key cannot be loaded', async () => {
    const d = deps()
    const load = vi.fn(() => Promise.resolve(KEY))
    load.mockRejectedValueOnce(new Error('secret unavailable'))
    d.value.loadTokenKey = load
    await expect(token(event(form()), d.value)).rejects.toThrow('secret unavailable')
    expect(d.transactions()).toHaveLength(0)
    expect((await token(event(form()), d.value)).statusCode).toBe(200)
  })

  it.each([
    ['a short code', event(form({ code: 'short' }))],
    ['a missing code_verifier', event(form({ code_verifier: undefined }))],
    ['an unreadable form', event('x'.repeat(9000))],
  ])('answers invalid_request for %s before any write', async (_name, request) => {
    const d = deps()
    const result = await token(request, d.value)
    expect(result.statusCode).toBe(400)
    expect(body(result).error).toBe('invalid_request')
    expect(d.capSite).not.toHaveBeenCalled()
    expect(d.send).not.toHaveBeenCalled()
  })

  it('answers invalid_target for another resource before any read', async () => {
    const d = deps()
    const result = await token(event(form({ resource: 'https://mcp.example.com/x' })), d.value)
    expect(result.statusCode).toBe(400)
    expect(body(result).error).toBe('invalid_target')
    expect(d.send).not.toHaveBeenCalled()
  })

  it('answers invalid_request for a repeated parameter', async () => {
    const d = deps()
    const fields = new URLSearchParams(form())
    fields.append('grant_type', 'refresh_token')
    const result = await token(event(fields.toString()), d.value)
    expect(result.statusCode).toBe(400)
    expect(body(result).error).toBe('invalid_request')
    expect(d.send).not.toHaveBeenCalled()
  })

  it('answers unsupported_grant_type for an unknown grant type', async () => {
    const d = deps()
    const result = await token(event(form({ grant_type: 'password' })), d.value)
    expect(result.statusCode).toBe(400)
    expect(body(result).error).toBe('unsupported_grant_type')
    expect(d.send).not.toHaveBeenCalled()
  })

  it('answers 429 when the token cap is reached and keeps the code usable', async () => {
    const d = deps()
    d.capSite.mockResolvedValueOnce({
      ok: false,
      message: 'Too many token requests.',
      resetAt: NOW,
    })
    const result = await token(event(form()), d.value)
    expect(result.statusCode).toBe(429)
    expect(body(result)).toEqual({
      error: 'temporarily_unavailable',
      error_description: 'Too many token requests.',
    })
    expect(d.capSite).toHaveBeenCalledWith('TOKEN')
    expect(d.grantHour).not.toHaveBeenCalled()
    expect(d.deletes()).toHaveLength(0)
    expect(d.transactions()).toHaveLength(0)
    expect((await token(event(form()), d.value)).statusCode).toBe(200)
  })

  it('leaves the site cap untouched for unknown codes', async () => {
    const d = deps({ code: 'missing' })
    for (let i = 0; i < 3; i++) {
      await expectInvalidGrant(token(event(form()), d.value))
    }
    expect(d.capSite).not.toHaveBeenCalled()
  })

  it('answers 429 when the grant hour cap is reached and keeps the code usable', async () => {
    const d = deps()
    d.grantHour.mockResolvedValueOnce({ ok: false, message: 'Too many.', resetAt: NOW })
    const result = await token(event(form()), d.value)
    expect(result.statusCode).toBe(429)
    expect(d.deletes()).toHaveLength(0)
    expect(d.transactions()).toHaveLength(0)
    expect((await token(event(form()), d.value)).statusCode).toBe(200)
  })
})

describe('token: refresh_token', () => {
  const RNOW = 1_900_000_000_400
  const RKEY = 'k'.repeat(64)
  const G = GRANT_ID
  const C = CLIENT_ID
  const S1 = 's'.repeat(43)
  const S2 = deriveNextSecret(RKEY, G, 2, S1)
  const S3 = deriveNextSecret(RKEY, G, 3, S2)
  const h = hashSecret

  const G0: GrantItem = {
    grantId: G,
    googleSub: '42',
    clientId: C,
    clientName: 'App',
    clientDomain: 'app.example.org',
    createdAt: '2026-12-01T00:00:00.000Z',
    refreshHash: h(S1),
    refreshGen: 1,
    pastRefreshHashes: [],
    rotatedAt: RNOW - 3_600_000,
    expiresAt: RNOW + 1e9,
    slot: 0,
  }

  const afterFirst = (): GrantItem => ({
    ...G0,
    refreshHash: h(S2),
    refreshGen: 2,
    pastRefreshHashes: [h(S1)],
    rotatedAt: RNOW,
  })

  interface RefreshOptions {
    grant?: GrantItem | undefined
    reads?: (GrantItem | undefined)[]
    member?: MemberItem | undefined
    caps?: TokenDeps['caps']
    send?: TokenDeps['send']
  }

  function refreshDeps(options: RefreshOptions = {}) {
    let clock = RNOW
    let stored = 'grant' in options ? options.grant : G0
    const reads = [...(options.reads ?? [])]
    const updates: UpdateCommand[] = []
    let applied = 0
    const send = vi.fn((command: DocCommand): Promise<DocOutput> => {
      const name = command.constructor.name
      if (name !== 'UpdateCommand') return Promise.reject(new Error(`unexpected ${name}`))
      const input = (command as UpdateCommand).input
      updates.push(command as UpdateCommand)
      const v = input.ExpressionAttributeValues!
      if (!stored || stored.refreshGen !== v[':g'] || stored.refreshHash !== v[':h']) {
        return Promise.reject(conflict())
      }
      stored = {
        ...stored,
        refreshHash: v[':nh'] as string,
        pastRefreshHashes: v[':past'] as string[],
        refreshGen: v[':g1'] as number,
        rotatedAt: v[':now'] as number,
        expiresAt: v[':exp'] as number,
        lastUsedAt: v[':iso'] as string,
      }
      applied += 1
      return Promise.resolve({})
    })
    const get = vi.fn(() =>
      Promise.resolve(reads.length > 0 ? reads.shift() : stored && { ...stored }),
    )
    const revoke = vi.fn(() => Promise.resolve(true))
    const member = 'member' in options ? options.member : activeMember()
    const capSite = vi.fn((): Promise<CapResult> => Promise.resolve({ ok: true }))
    const grantHour = vi.fn((): Promise<CapResult> => Promise.resolve({ ok: true }))
    const value: TokenDeps = {
      site,
      tableName: TABLE,
      send: options.send ?? send,
      caps: options.caps ?? { site: capSite, grantHour, warm: () => undefined },
      grants: { get, revoke },
      members: { get: vi.fn(() => Promise.resolve(member)) },
      loadTokenKey: () => Promise.resolve(RKEY),
      now: () => clock,
    }
    return {
      value,
      send,
      get,
      revoke,
      capSite,
      grantHour,
      updates,
      applied: () => applied,
      setGrant: (grant: GrantItem) => {
        stored = grant
      },
      setNow: (ms: number) => {
        clock = ms
      },
    }
  }

  const refreshForm = (overrides: Record<string, string | undefined> = {}) => {
    const fields: Record<string, string | undefined> = {
      grant_type: 'refresh_token',
      refresh_token: `${G}.${S1}`,
      client_id: C,
      ...overrides,
    }
    return event(
      Object.fromEntries(
        Object.entries(fields).filter((e): e is [string, string] => e[1] !== undefined),
      ),
    )
  }

  it('leaves every cap untouched for an unknown grant or a foreign client', async () => {
    const missing = refreshDeps({ grant: undefined })
    await expectInvalidGrant(token(refreshForm(), missing.value))
    expect(missing.capSite).not.toHaveBeenCalled()
    expect(missing.grantHour).not.toHaveBeenCalled()
    const foreign = refreshDeps()
    await expectInvalidGrant(
      token(refreshForm({ client_id: `dcr_${'b'.repeat(22)}` }), foreign.value),
    )
    expect(foreign.capSite).not.toHaveBeenCalled()
    expect(foreign.grantHour).not.toHaveBeenCalled()
  })

  it('writes no counter for a forged grant id', async () => {
    const counter = vi.fn((): Promise<DocOutput> => Promise.resolve({}))
    const caps = createPreSignInCaps({
      tableName: TABLE,
      send: counter,
      site: {
        ...site,
        timeZone: 'Asia/Dubai',
        limits: loadConfig('test/fixtures/deploy.json').limits,
      },
      now: () => RNOW,
      notify: vi.fn(async () => {}),
      memo: new Memo(() => RNOW),
    })
    const d = refreshDeps({ grant: undefined, caps, send: counter })
    for (let i = 0; i < 3; i++) await expectInvalidGrant(token(refreshForm(), d.value))
    expect(d.get).toHaveBeenCalledTimes(3)
    expect(counter).not.toHaveBeenCalled()
  })

  it('counts the site cap for a real grant and refuses when it is hit', async () => {
    const d = refreshDeps()
    d.capSite.mockResolvedValue({ ok: false, message: 'Too many token requests.', resetAt: RNOW })
    const result = await token(refreshForm(), d.value)
    expect(result.statusCode).toBe(429)
    expect(d.capSite).toHaveBeenCalledWith('TOKEN')
    expect(d.updates).toHaveLength(0)
    expect(d.revoke).not.toHaveBeenCalled()
  })

  it('rotates the refresh token and records the previous hash', async () => {
    const d = refreshDeps()
    const result = await token(refreshForm(), d.value)
    expect(result.statusCode).toBe(200)
    const out = body(result)
    expect(out.refresh_token).toBe(`${G}.${S2}`)
    expect(out.expires_in).toBe(3600)
    expect(verifyAccessToken(out.access_token as string, RKEY, EXPECTED, RNOW)).toMatchObject({
      sub: memberPseudonym(RKEY, '42'),
      grant_id: G,
      client_id: C,
      iat: Math.floor(RNOW / 1000),
      jti: accessTokenId(RKEY, G, 2),
    })
    expect(d.updates).toHaveLength(1)
    const input = d.updates[0]!.input
    expect(input.Key).toEqual(grantKey(G))
    expect(input.ConditionExpression).toBe('#rg = :g AND #rh = :h')
    const v = input.ExpressionAttributeValues!
    expect(v[':g1']).toBe(2)
    expect(v[':nh']).toBe(h(S2))
    expect(v[':past']).toEqual([h(S1)])
    expect(v[':now']).toBe(RNOW)
    expect(v[':iso']).toBe(new Date(RNOW).toISOString())
    expect(d.revoke).not.toHaveBeenCalled()
  })

  it('signs the same pseudonym on refresh and keeps the Google account ID out', async () => {
    const d = refreshDeps({
      grant: { ...G0, googleSub: GOOGLE_ID },
      member: activeMember({ googleSub: GOOGLE_ID }),
    })
    const access = body(await token(refreshForm(), d.value)).access_token as string
    expectNoGoogleId(access)
    const claims = verifyAccessToken(access, RKEY, EXPECTED, RNOW)
    expect(claims?.sub).toBe(memberPseudonym(RKEY, GOOGLE_ID))
  })

  it('returns the same pair to a retry inside the grace window, with one write', async () => {
    const d = refreshDeps()
    const first = body(await token(refreshForm(), d.value))
    d.setNow(RNOW + 5_000)
    const second = body(await token(refreshForm(), d.value))
    expect(second.access_token).toBe(first.access_token)
    expect(second.refresh_token).toBe(first.refresh_token)
    expect(second.expires_in).toBe((first.expires_in as number) - 5)
    const claims = verifyAccessToken(second.access_token as string, RKEY, EXPECTED, RNOW + 5_000)
    expect(claims?.iat).toBe(Math.floor(RNOW / 1000))
    expect(claims?.jti).toBe(accessTokenId(RKEY, G, 2))
    expect(d.updates).toHaveLength(1)
    expect(d.revoke).not.toHaveBeenCalled()
  })

  it('revokes on reuse of the previous token after the grace window', async () => {
    const d = refreshDeps({ grant: afterFirst() })
    d.setNow(RNOW + 10_001)
    await expectInvalidGrant(token(refreshForm(), d.value))
    expect(d.revoke).toHaveBeenCalledTimes(1)
    expect(d.revoke).toHaveBeenCalledWith(G, '42')
    expect(d.updates).toHaveLength(0)
  })

  it('revokes a replay after the grace window without counting any cap', async () => {
    const d = refreshDeps({ grant: afterFirst() })
    d.grantHour.mockResolvedValue({ ok: false, message: 'Too many.', resetAt: RNOW })
    d.capSite.mockResolvedValue({ ok: false, message: 'Too many.', resetAt: RNOW })
    d.setNow(RNOW + 10_001)
    await expectInvalidGrant(token(refreshForm(), d.value))
    expect(d.revoke).toHaveBeenCalledWith(G, '42')
    expect(d.grantHour).not.toHaveBeenCalled()
    expect(d.capSite).not.toHaveBeenCalled()
    expect(d.updates).toHaveLength(0)
  })

  it('refuses a grace retry with 429 when the caps are used up', async () => {
    const d = refreshDeps({ grant: afterFirst() })
    d.grantHour.mockResolvedValue({ ok: false, message: 'Too many.', resetAt: RNOW })
    d.setNow(RNOW + 5_000)
    const result = await token(refreshForm(), d.value)
    expect(result.statusCode).toBe(429)
    expect(d.grantHour).toHaveBeenCalledWith(G)
    expect(d.revoke).not.toHaveBeenCalled()
    expect(d.updates).toHaveLength(0)
  })

  it.each([
    [
      'two generations back',
      { refreshGen: 3, refreshHash: h(S3), pastRefreshHashes: [h(S2), h(S1)] },
    ],
    [
      'three generations back',
      {
        refreshGen: 4,
        refreshHash: h('x'.repeat(43)),
        pastRefreshHashes: [h(S3), h(S2), h(S1)],
      },
    ],
  ])('revokes a token %s even inside the grace window', async (_name, fields) => {
    const d = refreshDeps({ grant: { ...G0, ...fields, rotatedAt: RNOW - 1_000 } })
    await expectInvalidGrant(token(refreshForm(), d.value))
    expect(d.revoke).toHaveBeenCalledTimes(1)
    expect(d.updates).toHaveLength(0)
  })

  it('refuses an unknown secret with one read, no count, no revoke', async () => {
    const d = refreshDeps()
    await expectInvalidGrant(
      token(refreshForm({ refresh_token: `${G}.${'r'.repeat(43)}` }), d.value),
    )
    expect(d.get).toHaveBeenCalledTimes(1)
    expect(d.revoke).not.toHaveBeenCalled()
    expect(d.grantHour).not.toHaveBeenCalled()
    expect(d.capSite).not.toHaveBeenCalled()
    expect(d.send).not.toHaveBeenCalled()
    expect((await token(refreshForm(), d.value)).statusCode).toBe(200)
  })

  it.each([
    ['past[1] inside the grace window', [h(S2), h(S1)], RNOW - 1_000, RNOW],
    ['past[0] after the grace window', [h(S1)], RNOW, RNOW + 10_001],
  ])('revokes when %s is replayed', async (_name, past, rotatedAt, now) => {
    const d = refreshDeps({
      grant: { ...G0, refreshGen: 3, refreshHash: h(S3), pastRefreshHashes: past, rotatedAt },
    })
    d.setNow(now)
    await expectInvalidGrant(token(refreshForm(), d.value))
    expect(d.revoke).toHaveBeenCalledWith(G, '42')
    expect(d.updates).toHaveLength(0)
  })

  it.each([
    ['missing', undefined],
    ['expired', { ...G0, expiresAt: RNOW }],
    ['not activated', { ...G0, refreshHash: undefined }],
  ])('refuses a %s grant without revoking', async (_name, grant) => {
    const d = refreshDeps({ grant })
    await expectInvalidGrant(token(refreshForm(), d.value))
    expect(d.revoke).not.toHaveBeenCalled()
    expect(d.updates).toHaveLength(0)
  })

  it('serves both of two concurrent refreshes from one rotation', async () => {
    const d = refreshDeps({ reads: [G0, G0] })
    const [a, b] = await Promise.all([token(refreshForm(), d.value), token(refreshForm(), d.value)])
    expect(a.statusCode).toBe(200)
    expect(b.statusCode).toBe(200)
    expect(body(a)).toEqual(body(b))
    expect(d.updates).toHaveLength(2)
    expect(d.applied()).toBe(1)
    expect(d.get).toHaveBeenCalledTimes(3)
    expect(d.revoke).not.toHaveBeenCalled()
  })

  it('keeps only the newest five past hashes', async () => {
    const past = ['a', 'b', 'c', 'd', 'e'].map((c) => h(c.repeat(43)))
    const d = refreshDeps({ grant: { ...G0, pastRefreshHashes: past } })
    await token(refreshForm(), d.value)
    expect(d.updates[0]!.input.ExpressionAttributeValues![':past']).toEqual([
      h(S1),
      ...past.slice(0, 4),
    ])
  })

  it.each([
    ['blocked', activeMember({ status: 'blocked' })],
    ['missing', undefined],
    ['fenced at createdAt', activeMember({ mcpFenceAt: G0.createdAt })],
    ['fenced after createdAt', activeMember({ mcpFenceAt: '2026-12-02T00:00:00.000Z' })],
  ])('revokes when the member is %s', async (_name, member) => {
    const d = refreshDeps({ member })
    await expectInvalidGrant(token(refreshForm(), d.value))
    expect(d.revoke).toHaveBeenCalledWith(G, '42')
    expect(d.updates).toHaveLength(0)
  })

  it.each([
    ['a garbage refresh_token', refreshForm({ refresh_token: 'garbage' }), 'invalid_grant'],
    ['a missing client_id', refreshForm({ client_id: undefined }), 'invalid_request'],
  ])('refuses %s before any cap or table call', async (_name, request, error) => {
    const d = refreshDeps()
    const result = await token(request, d.value)
    expect(result.statusCode).toBe(400)
    expect(body(result).error).toBe(error)
    expect(d.capSite).not.toHaveBeenCalled()
    expect(d.send).not.toHaveBeenCalled()
    expect(d.get).not.toHaveBeenCalled()
  })

  it('answers invalid_target for another resource before any read', async () => {
    const d = refreshDeps()
    const result = await token(refreshForm({ resource: 'https://x.example' }), d.value)
    expect(result.statusCode).toBe(400)
    expect(body(result).error).toBe('invalid_target')
    expect(d.get).not.toHaveBeenCalled()
    expect((await token(refreshForm({ resource: RESOURCE }), d.value)).statusCode).toBe(200)
  })

  it('answers a warm grant-hour refusal without any counter write', async () => {
    const config = loadConfig('test/fixtures/deploy.json')
    const capSite = {
      ...site,
      timeZone: 'Asia/Dubai',
      limits: config.limits,
    }
    const H = 'H'.repeat(22)
    const counter = vi.fn((command: DocCommand): Promise<DocOutput> => {
      const key = (command as UpdateCommand).input.Key as { pk: string }
      if (key.pk === `GRANT#${G}`) return Promise.reject(conflict())
      return Promise.resolve({})
    })
    const caps = createPreSignInCaps({
      tableName: TABLE,
      send: counter,
      site: capSite,
      now: () => RNOW,
      notify: vi.fn(async () => {}),
      memo: new Memo(() => RNOW),
    })
    const d = refreshDeps({ caps, send: counter })

    const first = await token(refreshForm(), d.value)
    expect(first.statusCode).toBe(429)
    const message = body(first).error_description
    const calls = counter.mock.calls.length

    for (let i = 0; i < 5; i++) {
      const again = await token(refreshForm(), d.value)
      expect(again.statusCode).toBe(429)
      expect(body(again).error_description).toBe(message)
    }
    expect(counter).toHaveBeenCalledTimes(calls)

    await token(refreshForm({ refresh_token: `${H}.${S1}` }), d.value)
    expect(counter.mock.calls.length).toBeGreaterThan(calls)
  })
})
