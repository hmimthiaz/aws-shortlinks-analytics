import { createSign, generateKeyPairSync } from 'node:crypto'
import { FetchError } from 'aws-jwt-verify/error'
import { SimpleJwksCache, type Jwks } from 'aws-jwt-verify/jwk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  adminEmailMatches,
  createIdTokenVerifier,
  isAdmin,
  type IdClaims,
} from '../functions/app/id-token.js'

const POOL = 'eu-west-1_TestPool1'
const CLIENT = 'client123'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const { privateKey: otherKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
function sign(claims: Record<string, unknown>, key = privateKey, kid = 'k1'): string {
  const now = Math.floor(Date.now() / 1000)
  const body = {
    sub: 'sub-1',
    aud: CLIENT,
    iss: `https://cognito-idp.eu-west-1.amazonaws.com/${POOL}`,
    token_use: 'id',
    iat: now,
    auth_time: now,
    exp: now + 3600,
    email: 'Ops@Example.com',
    email_verified: true,
    identities: [
      { providerName: 'Google', providerType: 'Google', userId: '1234567890', primary: 'true' },
    ],
    ...claims,
  }
  const input = `${b64({ alg: 'RS256', kid, typ: 'JWT' })}.${b64(body)}`
  return `${input}.${createSign('RSA-SHA256').update(input).sign(key).toString('base64url')}`
}

const verify = createIdTokenVerifier(POOL, CLIENT, { jwks: { keys: [jwk] } as unknown as Jwks })

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('createIdTokenVerifier', () => {
  it('returns the claims of a valid token', async () => {
    const authTime = Math.floor(Date.now() / 1000) - 60
    await expect(verify(sign({ auth_time: authTime }))).resolves.toEqual({
      sub: 'sub-1',
      email: 'Ops@Example.com',
      emailVerified: true,
      googleSub: '1234567890',
      hd: null,
      authTime,
    })
  })

  it('reads the Google name and picture, cleaned', async () => {
    const claims = await verify(
      sign({ name: ' Ann\u202E Lee ', picture: 'https://lh3.googleusercontent.com/a/x' }),
    )
    expect(claims?.name).toBe('Ann Lee')
    expect(claims?.picture).toBe('https://lh3.googleusercontent.com/a/x')
  })

  it('leaves out a name or picture that does not pass the checks', async () => {
    const claims = await verify(sign({ name: '  ', picture: 'https://evil.example/x.png' }))
    expect(claims).not.toHaveProperty('name')
    expect(claims).not.toHaveProperty('picture')
  })

  it.each([
    ['a mixed-case domain', 'Example.COM', 'example.com'],
    ['absent', undefined, null],
    ['a value with a space', 'a b', null],
    ['not a string', 42, null],
  ])('reads custom:hd when it is %s', async (_label, hd, expected) => {
    expect((await verify(sign({ 'custom:hd': hd })))?.hd).toBe(expected)
  })

  it('accepts email_verified as a string', async () => {
    expect((await verify(sign({ email_verified: 'true' })))?.emailVerified).toBe(true)
    expect((await verify(sign({ email_verified: 'false' })))?.emailVerified).toBe(false)
  })

  it.each([
    ['missing', undefined],
    ['not an array', 'x'],
    ['no Google entry', [{ providerName: 'Facebook', userId: '1' }]],
    ['non-numeric userId', [{ providerName: 'Google', userId: 'abc' }]],
    ['no userId', [{ providerName: 'Google' }]],
  ])('returns googleSub null when identities are %s', async (_label, identities) => {
    const claims = await verify(sign({ identities }))
    expect(claims).toMatchObject({ sub: 'sub-1', email: 'Ops@Example.com', googleSub: null })
  })

  it('rejects a token signed by another key with the same kid', async () => {
    await expect(verify(sign({}, otherKey))).resolves.toBeNull()
  })

  it('rejects an expired token', async () => {
    await expect(verify(sign({ exp: Math.floor(Date.now() / 1000) - 60 }))).resolves.toBeNull()
  })

  it('rejects another audience', async () => {
    await expect(verify(sign({ aud: 'other' }))).resolves.toBeNull()
  })

  it('rejects an access token', async () => {
    await expect(verify(sign({ token_use: 'access' }))).resolves.toBeNull()
  })

  it('rejects another pool as issuer', async () => {
    const iss = 'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Other'
    await expect(verify(sign({ iss }))).resolves.toBeNull()
  })

  it('rejects a payload altered after signing', async () => {
    const [header, , signature] = sign({}).split('.')
    const forged = sign({ email: 'x@evil.test' }).split('.')[1]
    await expect(verify(`${header}.${forged}.${signature}`)).resolves.toBeNull()
  })

  it('rejects a token without email', async () => {
    await expect(verify(sign({ email: undefined }))).resolves.toBeNull()
  })

  it('rejects garbage and logs only the error name', async () => {
    await expect(verify('not-a-jwt')).resolves.toBeNull()
    const call: unknown[] = vi.mocked(console.warn).mock.calls[0] ?? []
    expect(call[0]).toBe('ID token rejected')
    expect(Object.keys(call[1] as object)).toEqual(['reason'])
    expect(typeof (call[1] as { reason: unknown }).reason).toBe('string')
  })

  it('rethrows a JWKS fetch failure instead of rejecting', async () => {
    const fetch = vi.fn(() => Promise.reject(new FetchError('https://jwks.test', 'down')))
    const failing = createIdTokenVerifier(POOL, CLIENT, {
      jwksCache: new SimpleJwksCache({ fetcher: { fetch } }),
    })
    await expect(failing(sign({}))).rejects.toBeInstanceOf(FetchError)
    expect(fetch).toHaveBeenCalled()
  })
})

const admin = { email: 'ops@example.com', googleSub: '1234567890' }
const claims: IdClaims = {
  sub: 'sub-1',
  email: 'Ops@Example.com',
  emailVerified: true,
  googleSub: '1234567890',
  hd: null,
}

describe('isAdmin', () => {
  it('accepts the pinned, verified admin', () => {
    expect(isAdmin(claims, admin)).toBe(true)
  })

  it.each<[string, IdClaims, typeof admin]>([
    ['sub differs', { ...claims, googleSub: '999' }, admin],
    ['identities missing', { ...claims, googleSub: null }, admin],
    ['email unverified', { ...claims, emailVerified: false }, admin],
    ['other email', { ...claims, email: 'other@example.com' }, admin],
    ['suffixed email', { ...claims, email: 'ops@example.com.evil.test' }, admin],
  ])('rejects when %s', (_label, c, a) => {
    expect(isAdmin(c, a)).toBe(false)
  })
})

describe('adminEmailMatches', () => {
  it('matches the verified email whatever googleSub is', () => {
    expect(adminEmailMatches(claims, admin.email)).toBe(true)
    expect(adminEmailMatches({ ...claims, googleSub: null }, admin.email)).toBe(true)
    expect(adminEmailMatches({ ...claims, googleSub: '999' }, admin.email)).toBe(true)
  })

  it('rejects an unverified or other email', () => {
    expect(adminEmailMatches({ ...claims, emailVerified: false }, admin.email)).toBe(false)
    expect(adminEmailMatches({ ...claims, email: 'other@example.com' }, admin.email)).toBe(false)
  })
})
