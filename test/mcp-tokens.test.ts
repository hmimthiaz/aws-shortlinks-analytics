import { createHmac, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  ACCESS_TOKEN_PATTERN,
  deriveNextSecret,
  formatRefreshToken,
  newGrantId,
  newRefreshSecret,
  parseRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from '../functions/mcp/tokens.js'
import type { AccessClaims } from '../functions/mcp/tokens.js'

const KEY = 'test-key-0123456789'
const AUD = 'https://mcp.example.com/mcp'
const GRANT = 'A'.repeat(22)
const claims: AccessClaims = { g: GRANT, s: '42', aud: AUD, exp: 2_000_000_000 }
const NOW = 1_900_000_000_000

describe('access tokens', () => {
  const token = signAccessToken(claims, KEY)

  it('round-trips before exp', () => {
    expect(verifyAccessToken(token, KEY, AUD, NOW)).toEqual(claims)
  })

  it('refuses at exactly exp', () => {
    expect(verifyAccessToken(token, KEY, AUD, 2_000_000_000_000)).toBeUndefined()
  })

  it('refuses another audience', () => {
    expect(verifyAccessToken(token, KEY, 'https://mcp.example.com/other', NOW)).toBeUndefined()
  })

  it('refuses another key', () => {
    expect(verifyAccessToken(token, 'other-key-0123456789', AUD, NOW)).toBeUndefined()
  })

  it('refuses a changed payload with the old signature', () => {
    const [payload, sig] = token.split('.')
    const json = Buffer.from(payload!, 'base64url').toString('utf8')
    expect(json).toContain('"s":"42"')
    const forged = Buffer.from(json.replace('"s":"42"', '"s":"43"')).toString('base64url')
    expect(verifyAccessToken(`${forged}.${sig}`, KEY, AUD, NOW)).toBeUndefined()
  })

  it('refuses junk without throwing', () => {
    expect(verifyAccessToken('x.y', KEY, AUD, NOW)).toBeUndefined()
    expect(verifyAccessToken('', KEY, AUD, NOW)).toBeUndefined()
    expect(verifyAccessToken('a'.repeat(2000), KEY, AUD, NOW)).toBeUndefined()
  })

  it('refuses a correctly signed payload that is not valid claims', () => {
    const sign = (p: string) => `${p}.${createHmac('sha256', KEY).update(p).digest('base64url')}`
    const notJson = Buffer.from('not json at all!!').toString('base64url')
    const badShape = Buffer.from(
      JSON.stringify({ g: 'short', s: '42', aud: AUD, exp: 2_000_000_000 }),
    ).toString('base64url')
    expect(verifyAccessToken(sign(notJson), KEY, AUD, NOW)).toBeUndefined()
    expect(verifyAccessToken(sign(badShape), KEY, AUD, NOW)).toBeUndefined()
  })

  it('never verifies random input', () => {
    for (let i = 0; i < 200; i++) {
      const junk = `${randomBytes(30).toString('base64url')}.${randomBytes(32).toString('base64url')}`
      expect(verifyAccessToken(junk, KEY, AUD, NOW)).toBeUndefined()
    }
  })

  it('pattern matches a signed token and refuses junk', () => {
    expect(ACCESS_TOKEN_PATTERN.test(token)).toBe(true)
    expect(ACCESS_TOKEN_PATTERN.test('x.y')).toBe(false)
  })
})

describe('refresh tokens', () => {
  it('parses and refuses a short secret', () => {
    expect(parseRefreshToken(`${GRANT}.${'b'.repeat(43)}`)).toEqual({
      grantId: GRANT,
      secret: 'b'.repeat(43),
    })
    expect(parseRefreshToken(`${GRANT}.${'b'.repeat(42)}`)).toBeUndefined()
  })

  it('formats round-trip through parse', () => {
    const t = formatRefreshToken(GRANT, 'b'.repeat(43))
    expect(parseRefreshToken(t)).toEqual({ grantId: GRANT, secret: 'b'.repeat(43) })
  })

  it('makes ids and secrets of the right size', () => {
    const id = newGrantId(() => Buffer.alloc(16, 1))
    expect(id).toHaveLength(22)
    expect(id).toBe(Buffer.alloc(16, 1).toString('base64url'))
    expect(newRefreshSecret(() => Buffer.alloc(32, 2))).toHaveLength(43)
    expect(newGrantId()).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(newRefreshSecret()).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('derives a stable next secret', () => {
    const s = 'c'.repeat(43)
    const a = deriveNextSecret(KEY, GRANT, 2, s)
    expect(deriveNextSecret(KEY, GRANT, 2, s)).toBe(a)
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(deriveNextSecret(KEY, GRANT, 3, s)).not.toBe(a)
    expect(deriveNextSecret('other-key', GRANT, 2, s)).not.toBe(a)
  })
})
