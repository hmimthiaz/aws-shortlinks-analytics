import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authorize } from '../functions/mcp/authorize.js'
import { register } from '../functions/mcp/clients.js'
import type { McpSite } from '../functions/mcp/context.js'
import { createHandler, type McpHandlerDeps } from '../functions/mcp/handler.js'
import { mcpEndpoint } from '../functions/mcp/mcp-endpoint.js'
import { revoke } from '../functions/mcp/revoke.js'
import { token } from '../functions/mcp/token.js'

const ok = (route: string) => ({ statusCode: 200, body: route })

vi.mock('../functions/mcp/mcp-endpoint.js', () => ({ mcpEndpoint: vi.fn() }))
vi.mock('../functions/mcp/authorize.js', () => ({ authorize: vi.fn() }))
vi.mock('../functions/mcp/token.js', () => ({ token: vi.fn() }))
vi.mock('../functions/mcp/revoke.js', () => ({ revoke: vi.fn() }))
vi.mock(import('../functions/mcp/clients.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  register: vi.fn(),
}))

const routes = [mcpEndpoint, authorize, token, revoke, register].map((fn) => vi.mocked(fn))

const site: McpSite = {
  domain: 'example.com',
  mcpHost: 'mcp.example.com',
  appOrigin: 'https://app.example.com',
  timeZone: 'UTC',
  limits: {} as McpSite['limits'],
  callsPerDay: 100,
  published: true,
}

function setup(accepted: string[] = ['new', 'old']) {
  const deps = {
    loadOriginSecrets: vi.fn(() => Promise.resolve(accepted)),
    metrics: { record: vi.fn() },
    site,
    endpoint: {} as McpHandlerDeps['endpoint'],
    authorize: {} as McpHandlerDeps['authorize'],
    tokens: {} as McpHandlerDeps['tokens'],
    register: {} as McpHandlerDeps['register'],
  }
  return { deps, handle: createHandler(deps) }
}

function event(method: string, path: string, secret?: string): APIGatewayProxyEventV2 {
  return {
    rawPath: path,
    requestContext: { http: { method } },
    headers: secret === undefined ? {} : { 'x-origin-verify': secret },
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2
}

beforeEach(() => {
  vi.mocked(mcpEndpoint).mockResolvedValue(ok('mcp'))
  vi.mocked(authorize).mockResolvedValue(ok('authorize'))
  vi.mocked(token).mockResolvedValue(ok('token'))
  vi.mocked(revoke).mockResolvedValue(ok('revoke'))
  vi.mocked(register).mockResolvedValue(ok('register'))
})

afterEach(() => {
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

describe('MCP handler origin secret', () => {
  const paths: [string, string][] = [
    ['POST', '/mcp'],
    ['POST', '/oauth/token'],
    ['GET', '/.well-known/oauth-authorization-server'],
  ]

  for (const [method, path] of paths) {
    for (const secret of [undefined, 'wrong']) {
      it(`refuses ${method} ${path} with header ${String(secret)}`, async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
        const { deps, handle } = setup()
        const result = await handle(event(method, path, secret))
        expect(result.statusCode).toBe(403)
        expect(JSON.parse(result.body ?? '')).toEqual({ error: 'forbidden' })
        expect(deps.metrics.record).toHaveBeenCalledTimes(1)
        expect(deps.metrics.record).toHaveBeenCalledWith('originSecret')
        for (const route of routes) expect(route).not.toHaveBeenCalled()
        expect(error).not.toHaveBeenCalled()
        expect(log).not.toHaveBeenCalled()
      })
    }
  }

  it('accepts the current and the previous secret only', async () => {
    const { deps, handle } = setup(['new', 'old'])
    expect((await handle(event('POST', '/mcp', 'old'))).statusCode).toBe(200)
    expect((await handle(event('POST', '/mcp', 'new'))).statusCode).toBe(200)
    expect((await handle(event('POST', '/mcp', 'other'))).statusCode).toBe(403)
    expect(mcpEndpoint).toHaveBeenCalledTimes(2)
    expect(deps.metrics.record).toHaveBeenCalledTimes(1)
  })
})

describe('MCP handler routes', () => {
  it('serves protected resource metadata', async () => {
    const { handle } = setup()
    const result = await handle(event('GET', '/.well-known/oauth-protected-resource', 'new'))
    expect(result.statusCode).toBe(200)
  })

  it('routes each OAuth path to its handler', async () => {
    const { handle } = setup()
    expect((await handle(event('GET', '/oauth/authorize', 'new'))).body).toBe('authorize')
    expect((await handle(event('POST', '/oauth/token', 'new'))).body).toBe('token')
    expect((await handle(event('POST', '/oauth/register', 'new'))).body).toBe('register')
    expect((await handle(event('POST', '/oauth/revoke', 'new'))).body).toBe('revoke')
    expect(authorize).toHaveBeenCalledWith({}, expect.anything())
  })

  it('records a limit refusal when an OAuth route answers 429', async () => {
    const { deps, handle } = setup()
    vi.mocked(token).mockResolvedValue({ statusCode: 429, body: 'cap' })
    vi.mocked(mcpEndpoint).mockResolvedValue({ statusCode: 429, body: 'cap' })
    expect((await handle(event('POST', '/oauth/token', 'new'))).statusCode).toBe(429)
    expect(deps.metrics.record).toHaveBeenCalledWith('limit')
    await handle(event('POST', '/mcp', 'new'))
    expect(deps.metrics.record).toHaveBeenCalledTimes(1)
  })

  it('answers 405 with allow for a known OAuth path and another method', async () => {
    const { handle } = setup()
    const result = await handle(event('GET', '/oauth/token', 'new'))
    expect(result.statusCode).toBe(405)
    expect(result.headers?.allow).toBe('POST')
    expect(token).not.toHaveBeenCalled()
  })

  it('answers 404 for an unknown path', async () => {
    const { handle } = setup()
    const result = await handle(event('GET', '/nope', 'new'))
    expect(result.statusCode).toBe(404)
    expect(JSON.parse(result.body ?? '')).toEqual({ error: 'not_found' })
  })

  it('answers 500 and logs the route name when a route throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.mocked(token).mockRejectedValue(new Error('boom'))
    const { handle } = setup()
    const result = await handle(event('POST', '/oauth/token', 'new'))
    expect(result.statusCode).toBe(500)
    expect(JSON.parse(result.body ?? '')).toEqual({ error: 'internal' })
    expect(error).toHaveBeenCalledWith('MCP request failed', { route: 'token', error: 'Error' })
  })
})
