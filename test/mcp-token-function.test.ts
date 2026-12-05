import nodeCrypto from 'node:crypto'
import { readFileSync } from 'node:fs'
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
    iss: `https://${host}`,
    sub: '123',
    aud: audience,
    exp: 2_000_000_000,
    iat: 1_999_996_400,
    jti: 'J'.repeat(22),
    client_id: `dcr_${'c'.repeat(22)}`,
    grant_id: 'A'.repeat(22),
    ...overrides,
  }
  return signAccessToken(claims, signingKey)
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

function withHeader(header: unknown, signingKey = key): string {
  const head = typeof header === 'string' ? header : encode(header)
  const payload = token().split('.')[1]!
  const sig = nodeCrypto
    .createHmac('sha256', signingKey)
    .update(`${head}.${payload}`)
    .digest('base64url')
  return `${head}.${payload}.${sig}`
}

const badHeaders: [string, string][] = [
  ['an alg none header', `Bearer ${withHeader({ alg: 'none', typ: 'at+jwt' })}`],
  ['an HS512 header', `Bearer ${withHeader({ alg: 'HS512', typ: 'at+jwt' })}`],
  ['a header with a kid', `Bearer ${withHeader({ alg: 'HS256', typ: 'at+jwt', kid: '1' })}`],
  [
    'an upper-cased header',
    `Bearer ${withHeader(encode({ alg: 'HS256', typ: 'at+jwt' }).toUpperCase())}`,
  ],
  [
    'an unsigned alg none token',
    `Bearer ${encode({ alg: 'none', typ: 'at+jwt' })}.${token().split('.')[1]!}.`,
  ],
  ['the old two-part format', `Bearer ${token().split('.').slice(1).join('.')}`],
]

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
    ...badHeaders,
  ])('answers 401 to %s', async (_name, authorization) => {
    expectUnauthorized((await run(authorization)).result)
  })

  it('fails closed when the key is not in the store', async () => {
    const missing = load('signature', () => Promise.reject(new Error('key not found')))
    expectUnauthorized(await missing({ request: request(`Bearer ${token()}`) }))
  })
})

describe('mcp-token function with a 512-character client id', () => {
  const clientId = `https://app.example.org/${'c'.repeat(512 - 24)}`
  const longToken = token({
    sub: '9'.repeat(255),
    client_id: clientId,
  })

  it('stays under 2,048 characters', () => {
    expect(clientId).toHaveLength(512)
    expect(longToken.length).toBeLessThan(2048)
  })

  it('passes in signature mode', async () => {
    const req = request(`Bearer ${longToken}`)
    expect(await load('signature', storedKey)({ request: req })).toBe(req)
  })

  it('passes in shape mode', () => {
    const req = request(`Bearer ${longToken}`)
    expect(load('shape', storedKey)({ request: req })).toBe(req)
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
    ...badHeaders,
  ])('answers 401 to %s', (_name, authorization) => {
    expectUnauthorized(run(authorization).result)
  })

  it('has no cloudfront import and no kvs', () => {
    const code = mcpTokenFunctionCode(host, 'shape')
    expect(code).not.toContain('cloudfront')
    expect(code).not.toContain('kvs')
  })
})

describe('the forged token in deploy step 21', () => {
  const guide = readFileSync('docs/deploy/21-mcp.md', 'utf8')
  const payloadJson = /payload=\$\(printf '([^']+)'/.exec(guide)?.[1] ?? ''
  const [head, sig] = /Bearer ([A-Za-z0-9_-]+)\.\$payload\.([A-Za-z0-9_-]+)"/.exec(guide)!.slice(1)
  const forged = `Bearer ${head}.${Buffer.from(payloadJson).toString('base64url')}.${sig}`

  it('is refused on Pro only by the signature check', async () => {
    const gets: string[] = []
    const handler = load('signature', (name) => {
      gets.push(name)
      return storedKey(name)
    })
    expectUnauthorized(await handler({ request: request(forged) }))
    expect(gets).toEqual(['token-key'])
  })

  it('passes the Free shape check', () => {
    const req = request(forged)
    expect(load('shape', storedKey)({ request: req })).toBe(req)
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
