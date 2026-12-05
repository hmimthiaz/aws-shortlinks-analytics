import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { describe, expect, it, vi } from 'vitest'
import type { McpSite } from '../functions/mcp/context.js'
import type { CapResult } from '../functions/mcp/limits.js'
import { revoke } from '../functions/mcp/revoke.js'
import type { TokenDeps } from '../functions/mcp/token.js'
import { formatRefreshToken, memberPseudonym, signAccessToken } from '../functions/mcp/tokens.js'
import { hashSecret, mcpResource, type GrantItem } from '../src/shared/mcp-oauth.js'

const NOW = Date.UTC(2026, 11, 5, 10, 0, 0)
const KEY = 'k'.repeat(32)
const GRANT_ID = 'G'.repeat(22)
const CLIENT_C = `dcr_${'a'.repeat(22)}`
const CLIENT_D = `dcr_${'b'.repeat(22)}`
const SECRET = 's'.repeat(43)
const OLD_SECRET = 'o'.repeat(43)

const site = { mcpHost: 'mcp.example.com', appOrigin: 'https://app.example.com' } as McpSite

const grantItem = (): GrantItem =>
  ({
    grantId: GRANT_ID,
    googleSub: '42',
    clientId: CLIENT_C,
    refreshHash: hashSecret(SECRET),
    pastRefreshHashes: [hashSecret(OLD_SECRET)],
    expiresAt: NOW + 60_000,
  }) as GrantItem

function setup(options: { siteCap?: CapResult; warm?: CapResult; grant?: GrantItem } = {}) {
  const capSite = vi.fn((): Promise<CapResult> => Promise.resolve(options.siteCap ?? { ok: true }))
  const grantHour = vi.fn((): Promise<CapResult> => Promise.resolve({ ok: true }))
  const get = vi.fn(() => Promise.resolve('grant' in options ? options.grant : grantItem()))
  const revokeGrant = vi.fn(() => Promise.resolve())
  const value = {
    site,
    tableName: 'data',
    send: vi.fn(),
    caps: { site: capSite, grantHour, warm: () => options.warm },
    grants: { get, revoke: revokeGrant },
    members: { get: vi.fn() },
    loadTokenKey: () => Promise.resolve(KEY),
    now: () => NOW,
  } as unknown as TokenDeps
  return { value, capSite, grantHour, get, revokeGrant }
}

const event = (fields: Record<string, string>) =>
  ({
    body: new URLSearchParams(fields).toString(),
    isBase64Encoded: false,
  }) as unknown as APIGatewayProxyEventV2

const body = (result: { body?: string }) =>
  JSON.parse(result.body ?? '{}') as Record<string, unknown>
const refreshToken = (secret = SECRET) => formatRefreshToken(GRANT_ID, secret)
const accessToken = (clientId = CLIENT_C, googleSub = '42') =>
  signAccessToken(
    {
      iss: `https://${site.mcpHost}`,
      sub: memberPseudonym(KEY, googleSub),
      aud: mcpResource(site.mcpHost),
      exp: Math.floor(NOW / 1000) + 600,
      iat: Math.floor(NOW / 1000),
      jti: 'J'.repeat(22),
      client_id: clientId,
      grant_id: GRANT_ID,
    },
    KEY,
  )

describe('revoke', () => {
  it('revokes the grant for a valid refresh token of the right client', async () => {
    const t = setup()
    const r = await revoke(event({ token: refreshToken(), client_id: CLIENT_C }), t.value)
    expect(r.statusCode).toBe(200)
    expect(body(r)).toEqual({})
    expect(t.revokeGrant).toHaveBeenCalledTimes(1)
    expect(t.revokeGrant).toHaveBeenCalledWith(GRANT_ID, '42')
  })

  it('does nothing when the client differs', async () => {
    const t = setup()
    const r = await revoke(event({ token: refreshToken(), client_id: CLIENT_D }), t.value)
    expect(r.statusCode).toBe(200)
    expect(body(r)).toEqual({})
    expect(t.revokeGrant).not.toHaveBeenCalled()
  })

  it('revokes for a valid access token', async () => {
    const t = setup()
    const r = await revoke(event({ token: accessToken(), client_id: CLIENT_C }), t.value)
    expect(r.statusCode).toBe(200)
    expect(t.revokeGrant).toHaveBeenCalledTimes(1)
    expect(t.revokeGrant).toHaveBeenCalledWith(GRANT_ID, '42')
  })

  it('does nothing for an access token of another member on the grant', async () => {
    const t = setup()
    const r = await revoke(
      event({ token: accessToken(CLIENT_C, '43'), client_id: CLIENT_C }),
      t.value,
    )
    expect(r.statusCode).toBe(200)
    expect(body(r)).toEqual({})
    expect(t.revokeGrant).not.toHaveBeenCalled()
  })

  it('revokes for an access token issued to a long client metadata URL', async () => {
    const clientId = `https://app.example.org/${'c'.repeat(488)}`
    const t = setup({ grant: { ...grantItem(), clientId } })
    const token = accessToken(clientId)
    expect(token.length).toBeGreaterThan(1000)
    const r = await revoke(event({ token, client_id: clientId }), t.value)
    expect(r.statusCode).toBe(200)
    expect(t.revokeGrant).toHaveBeenCalledWith(GRANT_ID, '42')
  })

  it('answers 200 and touches no cap or grant for garbage', async () => {
    const t = setup()
    const r = await revoke(event({ token: 'garbage', client_id: CLIENT_C }), t.value)
    expect(r.statusCode).toBe(200)
    expect(body(r)).toEqual({})
    expect(t.capSite).not.toHaveBeenCalled()
    expect(t.grantHour).not.toHaveBeenCalled()
    expect(t.get).not.toHaveBeenCalled()
  })

  it('revokes for a superseded refresh secret with the right client', async () => {
    const t = setup()
    await revoke(event({ token: refreshToken(OLD_SECRET), client_id: CLIENT_C }), t.value)
    expect(t.revokeGrant).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['missing', {}],
    ['empty', { client_id: '' }],
  ])('rejects a %s client_id and revokes nothing', async (_name, fields) => {
    const t = setup()
    const r = await revoke(event({ token: refreshToken(), ...fields }), t.value)
    expect(r.statusCode).toBe(400)
    expect(body(r)).toEqual({
      error: 'invalid_request',
      error_description: 'client_id is required.',
    })
    expect(t.get).not.toHaveBeenCalled()
    expect(t.revokeGrant).not.toHaveBeenCalled()
  })

  it('rejects a repeated token parameter', async () => {
    const t = setup()
    const r = await revoke(
      {
        body: `token=${refreshToken()}&token=${refreshToken()}&client_id=${CLIENT_C}`,
        isBase64Encoded: false,
      } as unknown as APIGatewayProxyEventV2,
      t.value,
    )
    expect(r.statusCode).toBe(400)
    expect(t.revokeGrant).not.toHaveBeenCalled()
  })

  it('rejects a missing token', async () => {
    const t = setup()
    const r = await revoke(event({ client_id: CLIENT_C }), t.value)
    expect(r.statusCode).toBe(400)
    expect(body(r).error).toBe('invalid_request')
  })

  it('revokes an owned grant even when the TOKEN cap is full', async () => {
    const full = { ok: false, message: 'Over the cap.', resetAt: NOW } as CapResult
    const t = setup({ siteCap: full, warm: full })
    const r = await revoke(event({ token: refreshToken(), client_id: CLIENT_C }), t.value)
    expect(r.statusCode).toBe(200)
    expect(body(r)).toEqual({})
    expect(t.revokeGrant).toHaveBeenCalledWith(GRANT_ID, '42')
  })

  it('counts nothing for an unknown grant, a foreign client or an owned grant', async () => {
    const missing = setup({ grant: undefined })
    const r = await revoke(event({ token: refreshToken(), client_id: CLIENT_C }), missing.value)
    expect(r.statusCode).toBe(200)
    expect(missing.get).toHaveBeenCalledTimes(1)
    const foreign = setup()
    await revoke(event({ token: refreshToken(), client_id: CLIENT_D }), foreign.value)
    await revoke(event({ token: refreshToken('r'.repeat(43)), client_id: CLIENT_C }), foreign.value)
    expect(foreign.revokeGrant).not.toHaveBeenCalled()
    const owned = setup()
    await revoke(event({ token: refreshToken(), client_id: CLIENT_C }), owned.value)
    for (const t of [missing, foreign, owned]) {
      expect(t.capSite).not.toHaveBeenCalled()
      expect(t.grantHour).not.toHaveBeenCalled()
    }
  })
})
