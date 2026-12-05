import nodeCrypto from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { signAccessToken, type AccessClaims } from '../functions/mcp/tokens.js'
import { mcpTokenFunctionCode, mcpTokenMode } from '../lib/mcp-token-function.js'

const host = 'mcp.example.com'
const audience = `https://${host}/mcp`
const metadata = `https://${host}/.well-known/oauth-protected-resource`
const key = 'k'.repeat(64)
const now = 1_900_000_000_000
const importLines = ["import cf from 'cloudfront'", "import crypto from 'crypto'"]

type Handler = (event: unknown) => unknown

function load(mode: 'signature' | 'shape', fakeGet: (name: string) => Promise<string>): Handler {
  const source = importLines.reduce(
    (code, line) => code.replace(line, ''),
    mcpTokenFunctionCode(host, mode),
  )
  const context: Record<string, unknown> = { crypto: nodeCrypto, Buffer, Date: { now: () => now } }
  if (mode === 'signature') context.cf = { kvs: () => ({ get: fakeGet }) }
  return runInNewContext(source + '\nhandler', context) as Handler
}

const storedKey = (name: string) =>
  name === 'token-key' ? Promise.resolve(key) : Promise.reject(new Error('missing'))

function token(overrides: Partial<AccessClaims> = {}, signingKey = key): string {
  const claims: AccessClaims = {
    g: 'A'.repeat(22),
    s: '123',
    aud: audience,
    exp: 2_000_000_000,
    ...overrides,
  }
  return signAccessToken(claims, signingKey)
}

function request(authorization?: string) {
  return { uri: '/mcp', headers: authorization ? { authorization: { value: authorization } } : {} }
}

function expectUnauthorized(result: unknown) {
  expect(result).toMatchObject({
    statusCode: 401,
    statusDescription: 'Unauthorized',
    headers: {
      'www-authenticate': { value: `Bearer resource_metadata="${metadata}"` },
      'content-type': { value: 'application/json' },
      'cache-control': { value: 'no-store' },
    },
    body: { encoding: 'text', data: '{"error":"invalid_token"}' },
  })
}

describe('mcp-token function, signature mode', () => {
  const handler = load('signature', storedKey)
  const run = async (authorization?: string) => {
    const req = request(authorization)
    return { req, result: await handler({ request: req }) }
  }

  it('passes a token made by signAccessToken with the same key', async () => {
    const { req, result } = await run(`Bearer ${token()}`)
    expect(result).toBe(req)
  })

  it.each(['Bearer', 'bearer', 'BEARER'])(
    'accepts the %s scheme and extra spaces',
    async (scheme) => {
      for (const gap of [' ', '  ']) {
        const { req, result } = await run(`${scheme}${gap}${token()}`)
        expect(result).toBe(req)
      }
    },
  )

  it.each([
    ['no header', undefined],
    ['a Basic header', 'Basic dXNlcjpwYXNz'],
    ['a wrong signature', `Bearer ${token({}, 'x'.repeat(64))}`],
    ['an expired token', `Bearer ${token({ exp: 1_800_000_000 })}`],
    ['a wrong audience', `Bearer ${token({ aud: 'https://mcp.example.com/other' })}`],
  ])('answers 401 to %s', async (_name, authorization) => {
    expectUnauthorized((await run(authorization)).result)
  })

  it('fails closed when the key is not in the store', async () => {
    const missing = load('signature', () => Promise.reject(new Error('key not found')))
    expectUnauthorized(await missing({ request: request(`Bearer ${token()}`) }))
  })
})

describe('mcp-token function, shape mode', () => {
  const handler = load('shape', storedKey)
  const run = (authorization?: string) => {
    const req = request(authorization)
    return { req, result: handler({ request: req }) }
  }

  it('passes a wrong signature with the right aud and a future exp', () => {
    const { req, result } = run(`Bearer ${token({}, 'x'.repeat(64))}`)
    expect(result).toBe(req)
  })

  it.each(['Bearer', 'bearer', 'BEARER'])('accepts the %s scheme and extra spaces', (scheme) => {
    for (const gap of [' ', '  ']) {
      const { req, result } = run(`${scheme}${gap}${token({}, 'x'.repeat(64))}`)
      expect(result).toBe(req)
    }
  })

  it.each([
    ['an expired token', `Bearer ${token({ exp: 1_800_000_000 })}`],
    ['a wrong audience', `Bearer ${token({ aud: 'https://mcp.example.com/other' })}`],
    ['no header', undefined],
    ['a malformed token', 'Bearer not-a-token'],
  ])('answers 401 to %s', (_name, authorization) => {
    expectUnauthorized(run(authorization).result)
  })

  it('has no cloudfront import and no kvs', () => {
    const code = mcpTokenFunctionCode(host, 'shape')
    expect(code).not.toContain('cloudfront')
    expect(code).not.toContain('kvs')
  })
})

describe('mcpTokenMode', () => {
  it('uses the signature check on pro and the shape check on free', () => {
    expect(mcpTokenMode('pro')).toBe('signature')
    expect(mcpTokenMode('free')).toBe('shape')
  })
})

describe('mcpTokenFunctionCode', () => {
  it.each(['signature', 'shape'] as const)(
    'fills the placeholders and stays under the size limit in %s mode',
    (mode) => {
      const code = mcpTokenFunctionCode('mcp.' + 'a'.repeat(50) + '.com', mode)
      expect(Buffer.byteLength(code)).toBeLessThan(10_240)
      expect(code).not.toContain('__AUDIENCE__')
      expect(code).not.toContain('__METADATA__')
    },
  )

  it('rejects a host that is not a plain hostname', () => {
    expect(() => mcpTokenFunctionCode("evil.com'; x='", 'signature')).toThrow('Invalid MCP host')
  })
})
