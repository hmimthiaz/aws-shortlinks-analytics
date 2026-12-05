import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { describe, expect, it, vi } from 'vitest'
import {
  DCR_CLIENT_ID,
  cleanClientName,
  redirectMatches,
  redirectUriAllowed,
  register,
  type RegisterDeps,
} from '../functions/mcp/clients.js'
import { BusyError, type CapResult } from '../functions/mcp/limits.js'

const NOW = Date.UTC(2026, 11, 5, 10, 0, 0)

function event(body: unknown): APIGatewayProxyEventV2 {
  return {
    rawPath: '/register',
    requestContext: { http: { method: 'POST' } },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  } as unknown as APIGatewayProxyEventV2
}

function deps(cap: CapResult | Error = { ok: true }) {
  const putClient = vi.fn(() => Promise.resolve())
  const site = vi.fn(() => (cap instanceof Error ? Promise.reject(cap) : Promise.resolve(cap)))
  const value: RegisterDeps = { store: { putClient }, caps: { site }, now: () => NOW }
  return { value, putClient, site }
}

const parse = (body: string | undefined) => JSON.parse(body ?? '') as Record<string, unknown>

describe('redirectUriAllowed', () => {
  it.each([
    'https://claude.example/api/callback',
    'http://127.0.0.1:33418/callback',
    'http://localhost:6274/oauth/callback',
    'http://localhost/cb',
    'http://127.0.0.1/callback',
  ])('allows %s', (uri) => {
    expect(redirectUriAllowed(uri)).toBe(true)
  })

  it.each([
    'http://example.com/cb',
    'http://example.com:8080/cb',
    'http://localhost.example.com/cb',
    'http://localhost:/cb',
    'http://u@localhost/cb',
    'http://localhost/cb#x',
    'https://u:p@example.com/cb',
    'https://example.com/cb#x',
    'javascript:alert(1)',
    'custom-scheme://cb',
    `https://example.com/${'a'.repeat(2048)}`,
    'not a url',
  ])('refuses %s', (uri) => {
    expect(redirectUriAllowed(uri)).toBe(false)
  })
})

describe('redirectMatches', () => {
  it('needs exact equality for https', () => {
    expect(redirectMatches(['https://app.example.com/cb'], 'https://app.example.com/cb')).toBe(true)
    expect(redirectMatches(['https://app.example.com/cb'], 'https://app.example.com/cb/')).toBe(
      false,
    )
    expect(redirectMatches(['https://app.example.com/cb'], 'https://app.example.com:8443/cb')).toBe(
      false,
    )
  })

  it('lets only the port differ for loopback', () => {
    const registered = ['http://127.0.0.1:1000/cb']
    expect(redirectMatches(registered, 'http://127.0.0.1:2000/cb')).toBe(true)
    expect(redirectMatches(registered, 'http://127.0.0.1:2000/cb2')).toBe(false)
    expect(redirectMatches(registered, 'http://localhost:2000/cb')).toBe(false)
    expect(redirectMatches(registered, 'http://127.0.0.1:2000/cb?x=1')).toBe(false)
    expect(redirectMatches(registered, 'https://127.0.0.1:2000/cb')).toBe(false)
  })

  it('matches a loopback address registered without a port at any port, same path only', () => {
    const registered = ['http://127.0.0.1/callback', 'http://localhost/callback']
    expect(redirectMatches(registered, 'http://127.0.0.1:61646/callback')).toBe(true)
    expect(redirectMatches(registered, 'http://localhost:61646/callback')).toBe(true)
    expect(redirectMatches(registered, 'http://127.0.0.1/callback')).toBe(true)
    expect(redirectMatches(registered, 'http://127.0.0.1:61646/other')).toBe(false)
    expect(redirectMatches(registered, 'http://127.0.0.1:61646/callback?x=1')).toBe(false)
    expect(redirectMatches(registered, 'http://example.com:61646/callback')).toBe(false)
    expect(redirectMatches(['http://127.0.0.1:1000/cb'], 'http://127.0.0.1/cb')).toBe(true)
  })
})

describe('cleanClientName', () => {
  it('strips control characters, collapses spaces and caps the length', () => {
    expect(cleanClientName('  Example\u0000  App\n ', 'h')).toBe('Example App')
    expect(cleanClientName('x'.repeat(100), 'h')).toHaveLength(80)
  })

  it('falls back to the host', () => {
    expect(cleanClientName(undefined, 'app.example.com')).toBe('app.example.com')
    expect(cleanClientName(' \u0007 ', 'app.example.com')).toBe('app.example.com')
    expect(cleanClientName(42, 'app.example.com')).toBe('app.example.com')
  })
})

describe('register', () => {
  it('registers a client', async () => {
    const d = deps()
    const result = await register(
      event({ redirect_uris: ['https://app.example.com/cb'], client_name: 'Example\u0000 App' }),
      d.value,
    )
    expect(result.statusCode).toBe(201)
    const body = parse(result.body)
    expect(body.client_name).toBe('Example App')
    expect(body.client_id).toMatch(DCR_CLIENT_ID)
    expect(body).toMatchObject({
      redirect_uris: ['https://app.example.com/cb'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      client_id_issued_at: Math.floor(NOW / 1000),
    })
    expect(d.site).toHaveBeenCalledWith('REGISTER')
    expect(d.putClient).toHaveBeenCalledTimes(1)
    expect(d.putClient).toHaveBeenCalledWith(
      {
        clientId: body.client_id,
        clientName: 'Example App',
        redirectUris: ['https://app.example.com/cb'],
        createdAt: new Date(NOW).toISOString(),
      },
      NOW,
    )
  })

  it('uses the first redirect host when no name is given and ignores unknown keys', async () => {
    const d = deps()
    const result = await register(
      event({
        redirect_uris: ['http://127.0.0.1:33418/callback'],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        logo_uri: 'https://x/logo.png',
      }),
      d.value,
    )
    expect(result.statusCode).toBe(201)
    expect(parse(result.body).client_name).toBe('127.0.0.1')
  })

  it.each([
    ['a secret auth method', { token_endpoint_auth_method: 'client_secret_basic' }],
    ['six redirect URIs', { redirect_uris: Array(6).fill('https://app.example.com/cb') }],
    ['no redirect URIs', { redirect_uris: [] }],
    ['a non-array redirect_uris', { redirect_uris: 'https://app.example.com/cb' }],
    ['an unsupported grant type', { grant_types: ['client_credentials'] }],
    ['an unsupported response type', { response_types: ['token'] }],
    ['a non-string client name', { client_name: 5 }],
  ])('refuses %s with invalid_client_metadata', async (_label, overrides) => {
    const d = deps()
    const result = await register(
      event({ redirect_uris: ['https://app.example.com/cb'], ...overrides }),
      d.value,
    )
    expect(result.statusCode).toBe(400)
    expect(parse(result.body).error).toBe('invalid_client_metadata')
    expect(d.putClient).not.toHaveBeenCalled()
  })

  it.each([['not json'], [JSON.stringify([1])], [JSON.stringify('x')]])(
    'refuses a bad body %s',
    async (body) => {
      const d = deps()
      const result = await register(event(body), d.value)
      expect(result.statusCode).toBe(400)
      expect(parse(result.body).error).toBe('invalid_client_metadata')
    },
  )

  it('refuses a bad redirect URI with invalid_redirect_uri', async () => {
    const d = deps()
    const result = await register(
      event({ redirect_uris: ['https://app.example.com/cb', 'http://example.com/cb'] }),
      d.value,
    )
    expect(result.statusCode).toBe(400)
    expect(parse(result.body).error).toBe('invalid_redirect_uri')
    expect(d.putClient).not.toHaveBeenCalled()
  })

  it.each([
    ['a CR LF', 'https://a.example/cb\r\nX: 1'],
    ['a space', 'https://a.example/c b'],
    ['a tab', 'https://a.example/c\tb'],
  ])('refuses a redirect URI with %s', async (_name, uri) => {
    const d = deps()
    const result = await register(event({ redirect_uris: [uri] }), d.value)
    expect(result.statusCode).toBe(400)
    expect(parse(result.body).error).toBe('invalid_redirect_uri')
    expect(d.putClient).not.toHaveBeenCalled()
  })

  it('returns 429 when the cap is refused, before storing anything', async () => {
    const d = deps({ ok: false, message: 'Too many registrations today.', resetAt: NOW + 1 })
    const result = await register(event({ redirect_uris: ['https://a.example/cb'] }), d.value)
    expect(result.statusCode).toBe(429)
    expect(parse(result.body)).toEqual({
      error: 'temporarily_unavailable',
      error_description: 'Too many registrations today.',
    })
    expect(d.putClient).not.toHaveBeenCalled()
  })

  it.each([
    ['unreadable JSON', '{not json'],
    ['no redirect URIs', {}],
    ['a bad redirect URI', { redirect_uris: ['http://example.com/cb'] }],
  ])('leaves the site cap untouched for %s', async (_name, body) => {
    const d = deps()
    const result = await register(event(body), d.value)
    expect(result.statusCode).toBe(400)
    expect(d.site).not.toHaveBeenCalled()
  })

  it('returns 503 when storing the client is throttled', async () => {
    const d = deps()
    d.putClient.mockRejectedValue(new BusyError())
    const result = await register(event({ redirect_uris: ['https://a.example/cb'] }), d.value)
    expect(result.statusCode).toBe(503)
    expect(parse(result.body).error_description).toBe('Busy, try later.')
  })

  it('returns 503 when the cap check is busy', async () => {
    const d = deps(new BusyError())
    const result = await register(event({ redirect_uris: ['https://a.example/cb'] }), d.value)
    expect(result.statusCode).toBe(503)
    expect(parse(result.body)).toEqual({
      error: 'temporarily_unavailable',
      error_description: 'Busy, try later.',
    })
    expect(d.putClient).not.toHaveBeenCalled()
  })

  it('rethrows other cap errors', async () => {
    const d = deps(new Error('boom'))
    await expect(
      register(event({ redirect_uris: ['https://a.example/cb'] }), d.value),
    ).rejects.toThrow('boom')
  })

  it('builds the client id from the random source', async () => {
    const d = deps()
    const result = await register(event({ redirect_uris: ['https://a.example/cb'] }), {
      ...d.value,
      random: (n) => Buffer.alloc(n, 0xff),
    })
    expect(parse(result.body).client_id).toBe(`dcr_${Buffer.alloc(16, 0xff).toString('base64url')}`)
  })
})
