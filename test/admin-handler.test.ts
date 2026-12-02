import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHandler, type AdminDeps } from '../functions/admin/handler.js'
import { json, type Result } from '../functions/admin/http.js'
import type { AdminIdentity, IdClaims } from '../functions/admin/id-token.js'

const ADMIN_CLAIMS: IdClaims = {
  sub: 'sub-1',
  email: 'OPS@example.com',
  emailVerified: true,
  googleSub: '1234567890',
}
const OTHER_CLAIMS: IdClaims = {
  sub: 'sub-2',
  email: 'someone@else.test',
  emailVerified: true,
  googleSub: '555',
}
const ADMIN: AdminIdentity = { email: 'ops@example.com', googleSub: '1234567890' }

function setup(claims: IdClaims = ADMIN_CLAIMS, admin: AdminIdentity = ADMIN) {
  const route = (name: string) => vi.fn(() => Promise.resolve(json(200, { route: name })))
  const deps = {
    admin,
    verifyIdToken: vi.fn((token: string) => Promise.resolve(token === 'good' ? claims : null)),
    auth: {
      login: vi.fn(() => json(200, { route: 'login' })),
      callback: route('callback'),
      refresh: route('refresh'),
      logout: route('logout'),
    },
    api: route('api'),
  } satisfies AdminDeps
  return { deps, handle: createHandler(deps) }
}

function event(
  method: string,
  path: string,
  options: { cookie?: string; csrf?: boolean; body?: string } = {},
): APIGatewayProxyEventV2 {
  return {
    rawPath: path,
    requestContext: { http: { method } },
    headers: options.csrf ? { 'x-shortlinks-admin': '1' } : {},
    cookies: options.cookie ? [options.cookie] : undefined,
    body: options.body,
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2
}

const GOOD = '__Host-shortlinks-id=good'

function body(result: Result): unknown {
  return JSON.parse(result.body ?? '')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('auth routes', () => {
  it('GET /api/auth/login calls login without a token check', async () => {
    const { deps, handle } = setup()
    const result = await handle(event('GET', '/api/auth/login'))
    expect(result.statusCode).toBe(200)
    expect(deps.auth.login).toHaveBeenCalledOnce()
    expect(deps.verifyIdToken).not.toHaveBeenCalled()
  })

  it('POST /api/auth/refresh with the CSRF header calls refresh', async () => {
    const { deps, handle } = setup()
    const e = event('POST', '/api/auth/refresh', { csrf: true })
    const result = await handle(e)
    expect(body(result)).toEqual({ route: 'refresh' })
    expect(deps.auth.refresh).toHaveBeenCalledWith(e)
  })

  it('POST /api/auth/refresh without the CSRF header is 403', async () => {
    const { deps, handle } = setup()
    const result = await handle(event('POST', '/api/auth/refresh'))
    expect(result.statusCode).toBe(403)
    expect(body(result)).toEqual({ error: 'csrf_header_missing' })
    expect(deps.auth.refresh).not.toHaveBeenCalled()
  })

  it('GET /api/auth/logout is 405', async () => {
    const { deps, handle } = setup()
    const result = await handle(event('GET', '/api/auth/logout'))
    expect(result.statusCode).toBe(405)
    expect(body(result)).toEqual({ error: 'method_not_allowed' })
    expect(deps.auth.logout).not.toHaveBeenCalled()
  })

  it('GET /api/auth/other is 404', async () => {
    const { handle } = setup()
    const result = await handle(event('GET', '/api/auth/other'))
    expect(result.statusCode).toBe(404)
    expect(body(result)).toEqual({ error: 'not_found' })
  })
})

describe('request gate', () => {
  it('OPTIONS is 403 csrf_header_missing', async () => {
    const { handle } = setup()
    const result = await handle(event('OPTIONS', '/api/links'))
    expect(result.statusCode).toBe(403)
    expect(body(result)).toEqual({ error: 'csrf_header_missing' })
  })

  it('non-API paths are 404', async () => {
    const { handle } = setup()
    const result = await handle(event('GET', '/index.html'))
    expect(result.statusCode).toBe(404)
    expect(body(result)).toEqual({ error: 'not_found' })
  })

  it('missing or bad cookie is 401', async () => {
    const { deps, handle } = setup()
    for (const cookie of [undefined, '__Host-shortlinks-id=bad']) {
      const result = await handle(event('GET', '/api/links', { cookie }))
      expect(result.statusCode).toBe(401)
      expect(body(result)).toEqual({ error: 'unauthenticated' })
    }
    expect(deps.api).not.toHaveBeenCalled()
  })

  it('admin claims reach the API', async () => {
    const { deps, handle } = setup()
    const result = await handle(event('GET', '/api/links', { cookie: GOOD }))
    expect(body(result)).toEqual({ route: 'api' })
    expect(deps.api).toHaveBeenCalledWith({
      method: 'GET',
      path: '/api/links',
      query: {},
      body: undefined,
      claims: ADMIN_CLAIMS,
    })
  })
})

describe('not approved', () => {
  it('another account gets 403 without googleSub', async () => {
    const { deps, handle } = setup(OTHER_CLAIMS)
    const links = await handle(event('GET', '/api/links', { cookie: GOOD }))
    expect(links.statusCode).toBe(403)
    expect(body(links)).toEqual({ error: 'not_approved' })
    const me = await handle(event('GET', '/api/me', { cookie: GOOD }))
    expect(me.statusCode).toBe(403)
    expect(body(me)).toEqual({ error: 'not_approved', email: 'someone@else.test' })
    expect(deps.api).not.toHaveBeenCalled()
  })

  it('admin email with a different Google sub sees its own sub on /api/me', async () => {
    const { deps, handle } = setup({ ...ADMIN_CLAIMS, googleSub: '999' })
    const links = await handle(event('GET', '/api/links', { cookie: GOOD }))
    expect(links.statusCode).toBe(403)
    expect(deps.api).not.toHaveBeenCalled()
    const me = await handle(event('GET', '/api/me', { cookie: GOOD }))
    expect(me.statusCode).toBe(403)
    expect(body(me)).toEqual({ error: 'not_approved', email: 'OPS@example.com', googleSub: '999' })
  })

  it('unset admin googleSub approves nobody and shows the sub to the admin', async () => {
    const { deps, handle } = setup(ADMIN_CLAIMS, { email: 'ops@example.com', googleSub: undefined })
    const links = await handle(event('GET', '/api/links', { cookie: GOOD }))
    expect(links.statusCode).toBe(403)
    expect(deps.api).not.toHaveBeenCalled()
    const me = await handle(event('GET', '/api/me', { cookie: GOOD }))
    expect(me.statusCode).toBe(403)
    expect(body(me)).toEqual({
      error: 'not_approved',
      email: 'OPS@example.com',
      googleSub: '1234567890',
    })
  })

  it('admin email without a Google identity gets no googleSub', async () => {
    const { handle } = setup({ ...ADMIN_CLAIMS, googleSub: null })
    const me = await handle(event('GET', '/api/me', { cookie: GOOD }))
    expect(me.statusCode).toBe(403)
    expect(body(me)).toEqual({ error: 'not_approved', email: 'OPS@example.com' })
  })

  it('unverified admin email gets no googleSub', async () => {
    const { handle } = setup({ ...ADMIN_CLAIMS, emailVerified: false })
    const me = await handle(event('GET', '/api/me', { cookie: GOOD }))
    expect(me.statusCode).toBe(403)
    expect(body(me)).toEqual({ error: 'not_approved', email: 'OPS@example.com' })
  })
})

describe('writes', () => {
  it('POST with CSRF header passes the parsed body to the API', async () => {
    const { deps, handle } = setup()
    const result = await handle(
      event('POST', '/api/links', {
        cookie: GOOD,
        csrf: true,
        body: '{"destination":"https://x.test"}',
      }),
    )
    expect(result.statusCode).toBe(200)
    expect(deps.api).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/links',
      query: {},
      body: { destination: 'https://x.test' },
      claims: ADMIN_CLAIMS,
    })
  })

  it('POST without the CSRF header never verifies the token', async () => {
    const { deps, handle } = setup()
    const result = await handle(
      event('POST', '/api/links', { cookie: GOOD, body: '{"destination":"https://x.test"}' }),
    )
    expect(result.statusCode).toBe(403)
    expect(body(result)).toEqual({ error: 'csrf_header_missing' })
    expect(deps.verifyIdToken).not.toHaveBeenCalled()
    expect(deps.api).not.toHaveBeenCalled()
  })

  it('invalid JSON is 400', async () => {
    const { deps, handle } = setup()
    const result = await handle(
      event('POST', '/api/links', { cookie: GOOD, csrf: true, body: '{' }),
    )
    expect(result.statusCode).toBe(400)
    expect(body(result)).toEqual({ error: 'invalid_request' })
    expect(deps.api).not.toHaveBeenCalled()
  })
})

describe('errors', () => {
  it('an API throw becomes 500 internal', async () => {
    const { deps, handle } = setup()
    deps.api.mockRejectedValueOnce(new Error('boom'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await handle(event('GET', '/api/links', { cookie: GOOD }))
    expect(result.statusCode).toBe(500)
    expect(body(result)).toEqual({ error: 'internal' })
    expect(log).toHaveBeenCalledWith(
      'Admin request failed',
      expect.objectContaining({ method: 'GET', path: '/api/links' }),
    )
  })
})
