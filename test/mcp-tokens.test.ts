import { createHmac, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  ACCESS_TOKEN_PATTERN,
  accessTokenId,
  deriveNextSecret,
  formatRefreshToken,
  memberPseudonym,
  newGrantId,
  newRefreshSecret,
  parseRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from '../functions/mcp/tokens.js'
import type { AccessClaims } from '../functions/mcp/tokens.js'

const KEY = 'test-key-0123456789'
const ISS = 'https://mcp.example.com'
const AUD = 'https://mcp.example.com/mcp'
const EXPECTED = { issuer: ISS, audience: AUD }
const GRANT = 'A'.repeat(22)
const HEADER = Buffer.from('{"alg":"HS256","typ":"at+jwt"}').toString('base64url')
const GOOGLE_ID = '109876543210987654321'
const SUB = memberPseudonym(KEY, GOOGLE_ID)
const claims: AccessClaims = {
  iss: ISS,
  sub: SUB,
  aud: AUD,
  exp: 2_000_000_000,
  iat: 1_999_996_400,
  jti: 'J'.repeat(22),
  client_id: `dcr_${'c'.repeat(22)}`,
  grant_id: GRANT,
}
const NOW = 1_900_000_000_000

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const signed = (header: string, payload: string, key = KEY) =>
  `${header}.${payload}.${createHmac('sha256', key).update(`${header}.${payload}`).digest('base64url')}`

describe('access tokens', () => {
  const token = signAccessToken(claims, KEY)

  it('is a JWT with the fixed HS256 at+jwt header and claims in a fixed order', () => {
    const [header, payload, sig] = token.split('.')
    expect(header).toBe(HEADER)
    expect(Buffer.from(payload!, 'base64url').toString('utf8')).toBe(JSON.stringify(claims))
    expect(sig).toBe(createHmac('sha256', KEY).update(`${header}.${payload}`).digest('base64url'))
    expect(token).not.toContain('=')
  })

  it('round-trips before exp', () => {
    expect(verifyAccessToken(token, KEY, EXPECTED, NOW)).toEqual(claims)
  })

  it('refuses at exactly exp', () => {
    expect(verifyAccessToken(token, KEY, EXPECTED, 2_000_000_000_000)).toBeUndefined()
  })

  it('refuses another audience', () => {
    const other = { issuer: ISS, audience: 'https://mcp.example.com/other' }
    expect(verifyAccessToken(token, KEY, other, NOW)).toBeUndefined()
  })

  it('refuses another issuer', () => {
    const other = { issuer: 'https://mcp.example.org', audience: AUD }
    expect(verifyAccessToken(token, KEY, other, NOW)).toBeUndefined()
  })

  it('refuses another key', () => {
    expect(verifyAccessToken(token, 'other-key-0123456789', EXPECTED, NOW)).toBeUndefined()
  })

  it('refuses a changed payload with the old signature', () => {
    const [header, payload, sig] = token.split('.')
    const json = Buffer.from(payload!, 'base64url').toString('utf8')
    expect(json).toContain(`"sub":"${SUB}"`)
    const other = memberPseudonym(KEY, '109876543210987654322')
    const forged = Buffer.from(json.replace(SUB, other)).toString('base64url')
    expect(verifyAccessToken(`${header}.${forged}.${sig}`, KEY, EXPECTED, NOW)).toBeUndefined()
  })

  it.each([
    ['alg none', { alg: 'none', typ: 'at+jwt' }],
    ['another alg', { alg: 'HS512', typ: 'at+jwt' }],
    ['another typ', { alg: 'HS256', typ: 'JWT' }],
    ['a kid', { alg: 'HS256', typ: 'at+jwt', kid: '1' }],
    ['reordered fields', { typ: 'at+jwt', alg: 'HS256' }],
  ])('refuses a correctly signed token with %s in the header', (_name, header) => {
    const payload = token.split('.')[1]!
    expect(verifyAccessToken(signed(encode(header), payload), KEY, EXPECTED, NOW)).toBeUndefined()
  })

  it('refuses an unsigned alg none token', () => {
    const payload = token.split('.')[1]!
    const none = `${encode({ alg: 'none', typ: 'at+jwt' })}.${payload}.`
    expect(verifyAccessToken(none, KEY, EXPECTED, NOW)).toBeUndefined()
  })

  it('refuses the old two-part format', () => {
    const payload = token.split('.')[1]!
    const old = `${payload}.${createHmac('sha256', KEY).update(payload).digest('base64url')}`
    expect(verifyAccessToken(old, KEY, EXPECTED, NOW)).toBeUndefined()
  })

  it('refuses junk without throwing', () => {
    expect(verifyAccessToken('x.y', KEY, EXPECTED, NOW)).toBeUndefined()
    expect(verifyAccessToken('', KEY, EXPECTED, NOW)).toBeUndefined()
    expect(verifyAccessToken('a'.repeat(2000), KEY, EXPECTED, NOW)).toBeUndefined()
  })

  it('refuses a correctly signed payload that is not valid claims', () => {
    const notJson = Buffer.from('not json at all!!').toString('base64url')
    expect(verifyAccessToken(signed(HEADER, notJson), KEY, EXPECTED, NOW)).toBeUndefined()
    for (const bad of [
      { grant_id: 'short' },
      { sub: 'abc' },
      { sub: GOOGLE_ID },
      { sub: `${SUB}A` },
      { sub: SUB.slice(1) },
      { jti: 'short' },
      { client_id: '' },
      { iat: 1.5 },
      { iss: undefined },
    ]) {
      const payload = encode({ ...claims, ...bad })
      expect(verifyAccessToken(signed(HEADER, payload), KEY, EXPECTED, NOW)).toBeUndefined()
    }
  })

  it('never verifies random input', () => {
    for (let i = 0; i < 200; i++) {
      const junk = `${HEADER}.${randomBytes(30).toString('base64url')}.${randomBytes(32).toString('base64url')}`
      expect(verifyAccessToken(junk, KEY, EXPECTED, NOW)).toBeUndefined()
    }
  })

  it('pattern matches a signed token and refuses junk', () => {
    expect(ACCESS_TOKEN_PATTERN.test(token)).toBe(true)
    expect(ACCESS_TOKEN_PATTERN.test('x.y')).toBe(false)
  })

  it('stays under 1,024 characters with a short client id', () => {
    expect(token.length).toBeLessThan(1024)
  })

  it('still verifies with the longest host and client metadata URL', () => {
    const host = `${'h'.repeat(249)}.com`
    const longest: AccessClaims = {
      ...claims,
      iss: `https://${host}`,
      aud: `https://${host}/mcp`,
      client_id: `https://${'c'.repeat(492)}.com/x`,
    }
    const t = signAccessToken(longest, KEY)
    const expected = { issuer: longest.iss, audience: longest.aud }
    expect(verifyAccessToken(t, KEY, expected, NOW)).toEqual(longest)
  })

  it('fits the patterns and 2,048 characters with every claim at its maximum', () => {
    const host = `${'h'.repeat(249)}.com`
    const worst: AccessClaims = {
      iss: `https://${host}`,
      sub: SUB,
      aud: `https://${host}/mcp`,
      exp: 9_999_999_999,
      iat: 9_999_999_999,
      jti: 'J'.repeat(22),
      client_id: `https://${'c'.repeat(497)}/x.json`,
      grant_id: 'A'.repeat(22),
    }
    expect(worst.client_id).toHaveLength(512)
    const t = signAccessToken(worst, KEY)
    expect(ACCESS_TOKEN_PATTERN.test(t)).toBe(true)
    expect(t.length).toBeLessThan(2048)
  })

  it('derives a stable 22-character token id per grant and generation', () => {
    const a = accessTokenId(KEY, GRANT, 2)
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(accessTokenId(KEY, GRANT, 2)).toBe(a)
    expect(accessTokenId(KEY, GRANT, 3)).not.toBe(a)
    expect(accessTokenId(KEY, 'B'.repeat(22), 2)).not.toBe(a)
    expect(accessTokenId('other-key', GRANT, 2)).not.toBe(a)
  })
})

describe('member pseudonyms', () => {
  it('is the 43-character base64url HMAC of the Google account ID', () => {
    const expected = createHmac('sha256', KEY).update(`sub:${GOOGLE_ID}`).digest('base64url')
    expect(SUB).toBe(expected)
    expect(SUB).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('is stable for a member and differs between members and keys', () => {
    expect(memberPseudonym(KEY, GOOGLE_ID)).toBe(SUB)
    expect(memberPseudonym(KEY, '109876543210987654322')).not.toBe(SUB)
    expect(memberPseudonym('other-key-0123456789', GOOGLE_ID)).not.toBe(SUB)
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
