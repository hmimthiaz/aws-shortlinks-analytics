import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  TokenEndpointError,
  TokenRejectedError,
  authorizeUrl,
  createPkce,
  createTokenClient,
  logoutUrl,
  type FetchFn,
  type OAuthConfig,
} from '../functions/admin/oauth.js'

const config: OAuthConfig = {
  authOrigin: 'https://auth.example.com',
  clientId: 'client123',
  redirectUri: 'https://admin.example.com/api/auth/callback',
  logoutUri: 'https://admin.example.com/',
}

function reply(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
}

function clientWith(response: Response | Error) {
  const fetchFn = vi.fn<FetchFn>(() =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
  )
  return { fetchFn, client: createTokenClient(config, fetchFn) }
}

describe('createPkce', () => {
  it('makes distinct 43-character url-safe state and verifier', () => {
    const pkce = createPkce()
    expect(pkce.state).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(pkce.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(pkce.state).not.toBe(pkce.verifier)
  })

  it('derives the challenge from the verifier', () => {
    const pkce = createPkce(() => Buffer.alloc(32, 1))
    expect(pkce.challenge).toBe(createHash('sha256').update(pkce.verifier).digest('base64url'))
  })
})

describe('urls', () => {
  it('builds the authorize url', () => {
    const url = new URL(authorizeUrl(config, { state: 's', verifier: 'v', challenge: 'ch' }))
    expect(`${url.origin}${url.pathname}`).toBe('https://auth.example.com/oauth2/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'client123',
      redirect_uri: config.redirectUri,
      scope: 'openid email profile',
      state: 's',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
      identity_provider: 'Google',
    })
  })

  it('builds the logout url', () => {
    expect(logoutUrl(config)).toBe(
      'https://auth.example.com/logout?client_id=client123&logout_uri=https%3A%2F%2Fadmin.example.com%2F',
    )
  })
})

describe('exchangeCode', () => {
  it('posts the code exchange and returns the tokens', async () => {
    const { fetchFn, client } = clientWith(
      reply({
        id_token: 'id',
        access_token: 'a',
        refresh_token: 'rt',
        expires_in: 3600,
        token_type: 'Bearer',
      }),
    )
    await expect(client.exchangeCode('c1', 'v1')).resolves.toEqual({
      idToken: 'id',
      refreshToken: 'rt',
    })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const [url, init] = fetchFn.mock.calls[0]!
    expect(url).toBe('https://auth.example.com/oauth2/token')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ 'content-type': 'application/x-www-form-urlencoded' })
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      grant_type: 'authorization_code',
      client_id: 'client123',
      code: 'c1',
      redirect_uri: config.redirectUri,
      code_verifier: 'v1',
    })
    expect([...(init.body as URLSearchParams).keys()]).toEqual([
      'grant_type',
      'client_id',
      'code',
      'redirect_uri',
      'code_verifier',
    ])
  })

  it('rejects when refresh_token is missing, without leaking inputs', async () => {
    const { client } = clientWith(reply({ id_token: 'id' }))
    const error = await client.exchangeCode('c1', 'v1').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TokenEndpointError)
    expect((error as Error).message).not.toContain('c1')
    expect((error as Error).message).not.toContain('v1')
  })
})

describe('refresh', () => {
  it('sends the refresh grant and returns the id token', async () => {
    const { fetchFn, client } = clientWith(reply({ id_token: 'id' }))
    await expect(client.refresh('r1')).resolves.toEqual({ idToken: 'id' })
    const init = fetchFn.mock.calls[0]![1]
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      grant_type: 'refresh_token',
      client_id: 'client123',
      refresh_token: 'r1',
    })
  })

  it('classifies invalid_grant as rejected', async () => {
    const { client } = clientWith(reply({ error: 'invalid_grant' }, 400))
    await expect(client.refresh('r1')).rejects.toBeInstanceOf(TokenRejectedError)
  })

  const transient: [string, () => Response | Error][] = [
    ['500', () => reply({}, 500)],
    ['503', () => reply({}, 503)],
    ['400 invalid_request', () => reply({ error: 'invalid_request' }, 400)],
    ['400 not json', () => reply('oops', 400)],
    ['network failure', () => new TypeError('fetch failed')],
    ['timeout', () => new DOMException('timed out', 'TimeoutError')],
  ]
  it.each(transient)('treats %s as transient', async (_name, make) => {
    const { client } = clientWith(make())
    const error = await client.refresh('r1').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TokenEndpointError)
    expect(error).not.toBeInstanceOf(TokenRejectedError)
  })
})

describe('revoke', () => {
  it('posts the token to the revoke endpoint', async () => {
    const { fetchFn, client } = clientWith(reply({}, 200))
    await expect(client.revoke('r1')).resolves.toBeUndefined()
    const [url, init] = fetchFn.mock.calls[0]!
    expect(url).toBe('https://auth.example.com/oauth2/revoke')
    expect((init.body as URLSearchParams).toString()).toBe('token=r1&client_id=client123')
  })

  it('rejects invalid_grant as rejected', async () => {
    const { client } = clientWith(reply({ error: 'invalid_grant' }, 400))
    await expect(client.revoke('r1')).rejects.toBeInstanceOf(TokenRejectedError)
  })

  it('rejects 503 as a plain endpoint error', async () => {
    const { client } = clientWith(reply({}, 503))
    const error = await client.revoke('r1').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TokenEndpointError)
    expect(error).not.toBeInstanceOf(TokenRejectedError)
  })
})
