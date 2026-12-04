import { createHash } from 'node:crypto'
import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import type { DeleteCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { describe, expect, it, vi } from 'vitest'
import { memberUnchangedCheck } from '../functions/app/grant-store.js'
import type { DocCommand, DocOutput } from '../functions/app/dynamo.js'
import type { MemberItem } from '../functions/app/member-store.js'
import type { McpSite } from '../functions/mcp/context.js'
import type { CapResult } from '../functions/mcp/limits.js'
import { token, type TokenDeps } from '../functions/mcp/token.js'
import { parseRefreshToken, verifyAccessToken } from '../functions/mcp/tokens.js'
import { hashSecret, type AuthCode } from '../src/shared/mcp-oauth.js'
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
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')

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
  siteCap?: CapResult
  grantCap?: CapResult
  transact?: Error
}

function deps(options: Options = {}) {
  const sent: DocCommand[] = []
  const send = vi.fn((command: DocCommand): Promise<DocOutput> => {
    sent.push(command)
    const name = command.constructor.name
    if (name === 'DeleteCommand') {
      if (options.code === 'missing') return Promise.reject(conflict())
      return Promise.resolve({ Attributes: { ...(options.code ?? codeItem()) } })
    }
    if (name === 'TransactWriteCommand') {
      if (options.transact) return Promise.reject(options.transact)
      return Promise.resolve({})
    }
    return Promise.reject(new Error(`unexpected ${name}`))
  })
  const member = 'member' in options ? options.member : activeMember()
  const membersGet = vi.fn(() => Promise.resolve(member))
  const capSite = vi.fn((): Promise<CapResult> => Promise.resolve(options.siteCap ?? { ok: true }))
  const grantHour = vi.fn((): Promise<CapResult> =>
    Promise.resolve(options.grantCap ?? { ok: true }),
  )
  const value: TokenDeps = {
    site,
    tableName: TABLE,
    send,
    caps: { site: capSite, grantHour },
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
    const claims = verifyAccessToken(out.access_token as string, KEY, RESOURCE, NOW)
    expect(claims?.s).toBe('42')
    expect(claims?.g).toBe(GRANT_ID)

    const del = d.deletes()[0]!.input
    expect(del.Key).toEqual(authCodeKey(hashSecret(CODE)))
    expect(del.ConditionExpression).toBe('attribute_exists(pk)')
    expect(del.ReturnValues).toBe('ALL_OLD')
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
    ['other resource', form({ resource: 'https://mcp.example.com/x' })],
  ])('refuses a %s with invalid_grant', async (_name, fields) => {
    const d = deps()
    await expectInvalidGrant(token(event(fields), d.value))
    expect(d.transactions()).toHaveLength(0)
  })

  it('refuses an expired code with invalid_grant', async () => {
    const d = deps({ code: codeItem({ expiresAt: NOW }) })
    await expectInvalidGrant(token(event(form()), d.value))
    expect(d.transactions()).toHaveLength(0)
  })

  it('refuses a replayed code because the delete condition fails', async () => {
    const d = deps({ code: 'missing' })
    await expectInvalidGrant(token(event(form()), d.value))
    expect(d.transactions()).toHaveLength(0)
    expect(d.grantHour).not.toHaveBeenCalled()
  })

  it('activates the grant in one transaction of four items', async () => {
    const d = deps()
    await token(event(form()), d.value)
    const member = activeMember()
    expect(d.transactions()).toHaveLength(1)
    const items = d.transactions()[0]!.input.TransactItems!
    expect(items).toHaveLength(4)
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
    ['fenced grant', ['ConditionalCheckFailed', 'None', 'None', 'None']],
    ['member changed', ['None', 'ConditionalCheckFailed', 'None', 'None']],
  ])('refuses a %s at activation with no tokens', async (_name, codes) => {
    const d = deps({ transact: cancelled(codes) })
    const result = await token(event(form()), d.value)
    expect(result.statusCode).toBe(400)
    const out = body(result)
    expect(out.error).toBe('invalid_grant')
    expect(out.access_token).toBeUndefined()
    expect(out.refresh_token).toBeUndefined()
  })

  it.each([0, 1, 2, 3])('answers 503 when the transaction is throttled at item %i', async (i) => {
    const codes = ['None', 'None', 'None', 'None']
    codes[i] = 'ThrottlingError'
    const d = deps({ transact: cancelled(codes) })
    const result = await token(event(form()), d.value)
    expect(result.statusCode).toBe(503)
    expect(body(result)).toEqual({
      error: 'temporarily_unavailable',
      error_description: 'Busy, try later.',
    })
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

  it('answers unsupported_grant_type for an unknown grant type', async () => {
    const d = deps()
    const result = await token(event(form({ grant_type: 'password' })), d.value)
    expect(result.statusCode).toBe(400)
    expect(body(result).error).toBe('unsupported_grant_type')
    expect(d.send).not.toHaveBeenCalled()
  })

  it('answers 429 when the token cap is reached, without touching the table', async () => {
    const d = deps({ siteCap: { ok: false, message: 'Too many token requests.', resetAt: NOW } })
    const result = await token(event(form()), d.value)
    expect(result.statusCode).toBe(429)
    expect(body(result)).toEqual({
      error: 'temporarily_unavailable',
      error_description: 'Too many token requests.',
    })
    expect(d.send).not.toHaveBeenCalled()
  })

  it('answers 429 when the grant hour cap is reached, after burning the code', async () => {
    const d = deps({ grantCap: { ok: false, message: 'Too many.', resetAt: NOW } })
    const result = await token(event(form()), d.value)
    expect(result.statusCode).toBe(429)
    expect(d.deletes()).toHaveLength(1)
    expect(d.transactions()).toHaveLength(0)
  })
})
