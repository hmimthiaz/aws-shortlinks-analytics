import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAuthRoutes } from '../functions/app/auth.js'
import type { Result } from '../functions/app/http.js'
import type { IdClaims, VerifyIdToken } from '../functions/app/id-token.js'
import {
  createPkce,
  TokenEndpointError,
  TokenRejectedError,
  type OAuthConfig,
  type TokenClient,
} from '../functions/app/oauth.js'

const oauth: OAuthConfig = {
  authOrigin: 'https://auth.example.com',
  clientId: 'client123',
  redirectUri: 'https://app.example.com/api/auth/callback',
  logoutUri: 'https://app.example.com/',
}
const random = (n: number) => Buffer.alloc(n, 7)
const pkce = createPkce(random)
const loginCookie = `__Host-shortlinks-login=${pkce.state}.${pkce.verifier}`
const claims = { sub: 'user-1' } as unknown as IdClaims

const CLEARED_LOGIN = '__Host-shortlinks-login=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0'
const CLEARED_ID = '__Host-shortlinks-id=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0'
const CLEARED_REFRESH =
  '__Host-shortlinks-refresh=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0'

function event(
  cookies?: string[],
  queryStringParameters?: Record<string, string>,
): APIGatewayProxyEventV2 {
  return {
    rawPath: '/api/auth/x',
    cookies,
    queryStringParameters,
    requestContext: { http: { method: 'GET' } },
  } as unknown as APIGatewayProxyEventV2
}

function setup() {
  const tokens = {
    exchangeCode: vi.fn<TokenClient['exchangeCode']>(() =>
      Promise.resolve({ idToken: 'id.tok.en', refreshToken: 'rt' }),
    ),
    refresh: vi.fn<TokenClient['refresh']>(() => Promise.resolve({ idToken: 'new.id.tok' })),
    revoke: vi.fn<TokenClient['revoke']>(() => Promise.resolve()),
  }
  const verifyIdToken = vi.fn<VerifyIdToken>(() => Promise.resolve(claims))
  const refreshProfile = vi.fn<(claims: IdClaims) => Promise<void>>(() => Promise.resolve())
  const routes = createAuthRoutes({ oauth, tokens, verifyIdToken, refreshProfile, random })
  return { tokens, verifyIdToken, refreshProfile, routes }
}

let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('login', () => {
  it('redirects to the authorize URL and sets the login cookie', () => {
    const { routes } = setup()
    const result = routes.login()
    expect(result.statusCode).toBe(302)
    const url = new URL(String(result.headers?.location))
    expect(url.searchParams.get('state')).toBe(pkce.state)
    expect(url.searchParams.get('code_challenge')).toBe(pkce.challenge)
    expect(result.cookies).toEqual([
      `__Host-shortlinks-login=${pkce.state}.${pkce.verifier}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`,
    ])
  })

  const R = 'r'.repeat(22)
  const loginValue = (result: Result): string =>
    String(result.cookies?.[0]).split(';', 1).join('').replace('__Host-shortlinks-login=', '')

  it('keeps a valid connect return path in the login cookie', () => {
    const { routes } = setup()
    const result = routes.login(event(undefined, { return: `/connect?request=${R}` }))
    expect(loginValue(result)).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}\.r{22}$/)
  })

  it.each([
    `https://evil.example/connect?request=${R}`,
    `/connect?request=${R}&x=1`,
    '/connect?request=short',
    '//evil.example',
  ])('ignores the return path %s', (value) => {
    const { routes } = setup()
    const result = routes.login(event(undefined, { return: value }))
    expect(loginValue(result)).toBe(`${pkce.state}.${pkce.verifier}`)
  })
})

describe('callback return path', () => {
  const R = 'r'.repeat(22)

  it('sends the member back to the connect screen with a three-part cookie', async () => {
    const { routes } = setup()
    const result = await routes.callback(
      event([`${loginCookie}.${R}`], { code: 'abc', state: pkce.state }),
    )
    expect(result.statusCode).toBe(302)
    expect(result.headers?.location).toBe(`/connect?request=${R}`)
  })

  it('sends the member home with a two-part cookie', async () => {
    const { routes } = setup()
    const result = await routes.callback(event([loginCookie], { code: 'abc', state: pkce.state }))
    expect(result.statusCode).toBe(302)
    expect(result.headers?.location).toBe('/')
  })

  it('fails sign-in when the third part is malformed', async () => {
    const { routes, tokens } = setup()
    const result = await routes.callback(
      event([`${loginCookie}.bad!`], { code: 'abc', state: pkce.state }),
    )
    expect(result.statusCode).toBe(302)
    expect(result.headers?.location).toBe('/?signin=failed')
    expect(tokens.exchangeCode).not.toHaveBeenCalled()
  })
})

describe('callback profile refresh', () => {
  async function signIn(s: ReturnType<typeof setup>) {
    const cookie = String(s.routes.login().cookies?.[0]).split(';', 1).join('')
    return s.routes.callback(event([cookie], { code: 'abc', state: pkce.state }))
  }

  it('refreshes the stored name and picture from the verified sign-in', async () => {
    const s = setup()
    await signIn(s)
    expect(s.refreshProfile).toHaveBeenCalledTimes(1)
    expect(s.refreshProfile).toHaveBeenCalledWith(claims)
  })

  it('still signs in when the refresh fails', async () => {
    const s = setup()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    s.refreshProfile.mockRejectedValueOnce(new Error('boom'))
    const result = await signIn(s)
    expect(result.statusCode).toBe(302)
    expect(result.headers?.location).toBe('/')
    expect(error).toHaveBeenCalledWith('Profile refresh failed', { error: 'Error' })
  })

  it('does not refresh when the token is rejected', async () => {
    const s = setup()
    s.verifyIdToken.mockResolvedValue(null)
    await signIn(s)
    expect(s.refreshProfile).not.toHaveBeenCalled()
  })
})

describe('callback', () => {
  it('exchanges the code and sets the token cookies', async () => {
    const { routes, tokens, verifyIdToken } = setup()
    const login = routes.login()
    const cookie = String(login.cookies?.[0]).split(';', 1).join('')
    const result = await routes.callback(event([cookie], { code: 'abc', state: pkce.state }))
    expect(tokens.exchangeCode).toHaveBeenCalledTimes(1)
    expect(tokens.exchangeCode).toHaveBeenCalledWith('abc', pkce.verifier)
    expect(verifyIdToken).toHaveBeenCalledWith('id.tok.en')
    expect(result.statusCode).toBe(302)
    expect(result.headers?.location).toBe('/')
    expect(result.cookies).toEqual([
      '__Host-shortlinks-id=id.tok.en; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=3600',
      '__Host-shortlinks-refresh=rt; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=604800',
      CLEARED_LOGIN,
    ])
  })

  const other = 'A'.repeat(43)
  const failures: {
    name: string
    cookies?: string[]
    query?: Record<string, string>
    arrange?: (s: ReturnType<typeof setup>) => void
    exchanges: boolean
    reason: string
  }[] = [
    {
      name: 'Cognito error param',
      cookies: [loginCookie],
      query: { error: 'access_denied', state: pkce.state },
      exchanges: false,
      reason: 'cognito_error',
    },
    {
      name: 'missing code',
      cookies: [loginCookie],
      query: { state: pkce.state },
      exchanges: false,
      reason: 'bad_query',
    },
    {
      name: 'state mismatch',
      cookies: [loginCookie],
      query: { code: 'abc', state: other },
      exchanges: false,
      reason: 'state_mismatch',
    },
    {
      name: 'no login cookie',
      query: { code: 'abc', state: pkce.state },
      exchanges: false,
      reason: 'no_login_cookie',
    },
    {
      name: 'malformed login cookie',
      cookies: ['__Host-shortlinks-login=x.y'],
      query: { code: 'abc', state: pkce.state },
      exchanges: false,
      reason: 'no_login_cookie',
    },
    {
      name: 'token rejected',
      cookies: [loginCookie],
      query: { code: 'abc', state: pkce.state },
      arrange: (s) => s.tokens.exchangeCode.mockRejectedValue(new TokenRejectedError('rejected')),
      exchanges: true,
      reason: 'token_exchange',
    },
    {
      name: 'transient token endpoint error',
      cookies: [loginCookie],
      query: { code: 'abc', state: pkce.state },
      arrange: (s) =>
        s.tokens.exchangeCode.mockRejectedValue(new TokenEndpointError('Token endpoint 503')),
      exchanges: true,
      reason: 'token_exchange',
    },
    {
      name: 'ID token rejected',
      cookies: [loginCookie],
      query: { code: 'abc', state: pkce.state },
      arrange: (s) => s.verifyIdToken.mockResolvedValue(null),
      exchanges: true,
      reason: 'id_token',
    },
  ]

  it.each(failures)('fails sign-in on $name', async (failure) => {
    const s = setup()
    failure.arrange?.(s)
    const result = await s.routes.callback(event(failure.cookies, failure.query))
    expect(result.statusCode).toBe(302)
    expect(result.headers?.location).toBe('/?signin=failed')
    expect(result.cookies).toEqual([CLEARED_LOGIN])
    expect(s.tokens.exchangeCode).toHaveBeenCalledTimes(failure.exchanges ? 1 : 0)
    expect(warn).toHaveBeenCalledWith('Sign-in failed', { reason: failure.reason })
  })
})

describe('refresh', () => {
  const withCookie = () => event(['__Host-shortlinks-refresh=rt'])

  it('sets a new ID cookie', async () => {
    const { routes, tokens } = setup()
    const result = await routes.refresh(withCookie())
    expect(tokens.refresh).toHaveBeenCalledWith('rt')
    expect(result.statusCode).toBe(204)
    expect(result.cookies).toEqual([
      '__Host-shortlinks-id=new.id.tok; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=3600',
    ])
  })

  function expectUnauthenticated(result: Result) {
    expect(result.statusCode).toBe(401)
    expect(JSON.parse(String(result.body))).toEqual({ error: 'unauthenticated' })
    expect(result.cookies).toEqual([CLEARED_ID, CLEARED_REFRESH])
  }

  it('answers 401 without a refresh cookie', async () => {
    const { routes, tokens } = setup()
    expectUnauthenticated(await routes.refresh(event()))
    expect(tokens.refresh).not.toHaveBeenCalled()
  })

  it('answers 401 when the refresh token is rejected', async () => {
    const { routes, tokens } = setup()
    tokens.refresh.mockRejectedValue(new TokenRejectedError('invalid_grant'))
    expectUnauthenticated(await routes.refresh(withCookie()))
  })

  it('answers 401 when the new ID token is rejected', async () => {
    const { routes, verifyIdToken } = setup()
    verifyIdToken.mockResolvedValue(null)
    expectUnauthenticated(await routes.refresh(withCookie()))
  })

  it.each(['Token endpoint 500', 'Token endpoint unreachable'])(
    'answers 503 without cookies on %s',
    async (message) => {
      const { routes, tokens } = setup()
      tokens.refresh.mockRejectedValue(new TokenEndpointError(message))
      const result = await routes.refresh(withCookie())
      expect(result.statusCode).toBe(503)
      expect(JSON.parse(String(result.body))).toEqual({ error: 'unavailable' })
      expect(result.cookies).toBeUndefined()
      expect(warn).toHaveBeenCalledWith('Refresh unavailable', { reason: message })
    },
  )

  it('propagates a verifier error', async () => {
    const { routes, verifyIdToken } = setup()
    verifyIdToken.mockRejectedValue(new Error('JWKS fetch failed'))
    await expect(routes.refresh(withCookie())).rejects.toThrow('JWKS fetch failed')
  })
})

describe('logout', () => {
  const logoutUrl =
    'https://auth.example.com/logout?client_id=client123&logout_uri=https%3A%2F%2Fapp.example.com%2F'

  function expectLoggedOut(result: Result) {
    expect(result.statusCode).toBe(200)
    expect(JSON.parse(String(result.body))).toEqual({ logoutUrl })
    expect(result.cookies).toEqual([CLEARED_ID, CLEARED_REFRESH])
  }

  it('revokes the refresh token', async () => {
    const { routes, tokens } = setup()
    expectLoggedOut(await routes.logout(event(['__Host-shortlinks-refresh=rt'])))
    expect(tokens.revoke).toHaveBeenCalledWith('rt')
  })

  it('still logs out when revoke fails', async () => {
    const { routes, tokens } = setup()
    tokens.revoke.mockRejectedValue(new TokenEndpointError('Token endpoint 500'))
    expectLoggedOut(await routes.logout(event(['__Host-shortlinks-refresh=rt'])))
    expect(warn).toHaveBeenCalledWith('Revoke failed')
  })

  it('skips revoke without a refresh cookie', async () => {
    const { routes, tokens } = setup()
    expectLoggedOut(await routes.logout(event()))
    expect(tokens.revoke).not.toHaveBeenCalled()
  })
})
