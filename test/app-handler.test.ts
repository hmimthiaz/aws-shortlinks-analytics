import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Actor } from '../functions/app/actor.js'
import { createHandler, type AppDeps } from '../functions/app/handler.js'
import { json, type Result } from '../functions/app/http.js'
import type { IdClaims } from '../functions/app/id-token.js'

const ADMIN_CLAIMS: IdClaims = {
  sub: 'sub-1',
  email: 'OPS@example.com',
  emailVerified: true,
  googleSub: '1234567890',
  hd: null,
}

function actorOf(claims: IdClaims): Actor | undefined {
  if (claims.googleSub === null) return undefined
  return {
    claims,
    googleSub: claims.googleSub,
    emailNorm: claims.email.toLowerCase(),
    isAdmin: true,
    state: 'member',
  }
}

function setup(claims: IdClaims = ADMIN_CLAIMS) {
  const route = (name: string) => vi.fn(() => Promise.resolve(json(200, { route: name })))
  const deps = {
    verifyIdToken: vi.fn((token: string) => Promise.resolve(token === 'good' ? claims : null)),
    resolveActor: vi.fn((c: IdClaims) => Promise.resolve(actorOf(c))),
    auth: {
      login: vi.fn(() => json(200, { route: 'login' })),
      callback: route('callback'),
      refresh: route('refresh'),
      logout: route('logout'),
    },
    api: route('api'),
  } satisfies AppDeps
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
    headers: options.csrf ? { 'x-shortlinks-app': '1' } : {},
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

  it('resolved claims reach the API with their actor', async () => {
    const { deps, handle } = setup()
    const result = await handle(event('GET', '/api/links', { cookie: GOOD }))
    expect(body(result)).toEqual({ route: 'api' })
    expect(deps.resolveActor).toHaveBeenCalledWith(ADMIN_CLAIMS)
    expect(deps.api).toHaveBeenCalledWith({
      method: 'GET',
      path: '/api/links',
      query: {},
      body: undefined,
      claims: ADMIN_CLAIMS,
      actor: actorOf(ADMIN_CLAIMS),
    })
  })
})

describe('no actor', () => {
  it('claims without a Google sub get 403 with their email on every route', async () => {
    const { deps, handle } = setup({ ...ADMIN_CLAIMS, googleSub: null })
    for (const path of ['/api/me', '/api/links']) {
      const result = await handle(event('GET', path, { cookie: GOOD }))
      expect(result.statusCode).toBe(403)
      expect(body(result)).toEqual({ error: 'not_approved', email: 'OPS@example.com' })
    }
    expect(deps.api).not.toHaveBeenCalled()
  })

  it('checks CSRF before verifying or resolving', async () => {
    const { deps, handle } = setup({ ...ADMIN_CLAIMS, googleSub: null })
    const result = await handle(event('POST', '/api/links', { cookie: GOOD }))
    expect(body(result)).toEqual({ error: 'csrf_header_missing' })
    expect(deps.verifyIdToken).not.toHaveBeenCalled()
    expect(deps.resolveActor).not.toHaveBeenCalled()
  })
})

describe('contact route', () => {
  function withContact() {
    const { deps } = setup()
    const contact = vi.fn<(e: APIGatewayProxyEventV2) => Promise<Result>>(() =>
      Promise.resolve(json(200, { route: 'contact' })),
    )
    const full = { ...deps, contact } satisfies AppDeps
    return { deps: full, handle: createHandler(full) }
  }

  it('OPTIONS /api/contact reaches the contact route before the CSRF check', async () => {
    const { deps, handle } = withContact()
    const e = event('OPTIONS', '/api/contact')
    const result = await handle(e)
    expect(body(result)).toEqual({ route: 'contact' })
    expect(deps.contact).toHaveBeenCalledWith(e)
    expect(deps.verifyIdToken).not.toHaveBeenCalled()
  })

  it('POST /api/contact without the CSRF header reaches the contact route unverified', async () => {
    const { deps, handle } = withContact()
    const e = event('POST', '/api/contact', { cookie: GOOD, body: '{}' })
    const result = await handle(e)
    expect(body(result)).toEqual({ route: 'contact' })
    expect(deps.contact).toHaveBeenCalledWith(e)
    expect(deps.verifyIdToken).not.toHaveBeenCalled()
    expect(deps.resolveActor).not.toHaveBeenCalled()
    expect(deps.api).not.toHaveBeenCalled()
  })

  it('without a contact route /api/contact is 404', async () => {
    const { deps, handle } = setup()
    for (const method of ['OPTIONS', 'POST']) {
      const result = await handle(event(method, '/api/contact'))
      expect(result.statusCode).toBe(404)
      expect(body(result)).toEqual({ error: 'not_found' })
    }
    expect(deps.verifyIdToken).not.toHaveBeenCalled()
  })

  it('other routes keep their CSRF and cookie checks', async () => {
    const { deps, handle } = withContact()
    const post = await handle(event('POST', '/api/links', { body: '{}' }))
    expect(post.statusCode).toBe(403)
    expect(body(post)).toEqual({ error: 'csrf_header_missing' })
    const me = await handle(event('GET', '/api/me'))
    expect(me.statusCode).toBe(401)
    expect(body(me)).toEqual({ error: 'unauthenticated' })
    expect(deps.contact).not.toHaveBeenCalled()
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
      actor: actorOf(ADMIN_CLAIMS),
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
    expect(log).toHaveBeenCalledWith('App request failed', {
      method: 'GET',
      route: '/api/links',
      error: 'Error',
    })
  })

  it('logs a route template and the error name, never path values or the message', async () => {
    const { deps, handle } = setup()
    deps.api.mockRejectedValue(new Error('failed for a@x.test'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const paths = {
      '/api/admin/blocks/email/a@x.test': '/api/admin/blocks/email/:value',
      '/api/admin/members/123/block': '/api/admin/members/:value/block',
      '/api/links/abc/stats': '/api/links/:value/stats',
      '/api/a@x.test/unknown': '/api/:value/:value',
    }
    for (const [path, route] of Object.entries(paths)) {
      await handle(event('DELETE', path, { cookie: GOOD, csrf: true }))
      expect(log).toHaveBeenLastCalledWith('App request failed', {
        method: 'DELETE',
        route,
        error: 'Error',
      })
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain('a@x.test')
  })
})
