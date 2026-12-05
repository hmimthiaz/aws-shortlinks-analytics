import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

// RFC 9068 claims, in the order they are signed: a refresh retry inside the grace window must
// get back the very same bytes.
export interface AccessClaims {
  iss: string
  sub: string
  aud: string
  exp: number
  iat: number
  jti: string
  client_id: string
  grant_id: string
}

export interface AccessAudience {
  issuer: string
  audience: string
}

// Base64url of {"alg":"HS256","typ":"at+jwt"}. Any other header is refused, never negotiated.
const ACCESS_TOKEN_HEADER = 'eyJhbGciOiJIUzI1NiIsInR5cCI6ImF0K2p3dCJ9'

export const ACCESS_TOKEN_PATTERN = new RegExp(
  `^${ACCESS_TOKEN_HEADER}\\.[A-Za-z0-9_-]{20,2000}\\.[A-Za-z0-9_-]{43}$`,
)
const REFRESH_TOKEN_PATTERN = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/
const ID = /^[A-Za-z0-9_-]{22}$/
const PSEUDONYM = /^[A-Za-z0-9_-]{43}$/

const claimsSchema = z.object({
  iss: z.string().max(261),
  sub: z.string().regex(PSEUDONYM),
  aud: z.string().max(265),
  exp: z.number().int(),
  iat: z.number().int(),
  jti: z.string().regex(ID),
  client_id: z.string().min(1).max(512),
  grant_id: z.string().regex(ID),
})

const hmac = (key: string, data: string): string =>
  createHmac('sha256', Buffer.from(key, 'utf8')).update(data, 'ascii').digest('base64url')

// The token's sub: one per member across every connection, so it carries no Google account ID.
export function memberPseudonym(key: string, googleSub: string): string {
  return hmac(key, `sub:${googleSub}`)
}

export function signAccessToken(claims: AccessClaims, key: string): string {
  const json = JSON.stringify({
    iss: claims.iss,
    sub: claims.sub,
    aud: claims.aud,
    exp: claims.exp,
    iat: claims.iat,
    jti: claims.jti,
    client_id: claims.client_id,
    grant_id: claims.grant_id,
  })
  const signed = `${ACCESS_TOKEN_HEADER}.${Buffer.from(json, 'utf8').toString('base64url')}`
  return `${signed}.${hmac(key, signed)}`
}

export function verifyAccessToken(
  token: string,
  key: string,
  expected: AccessAudience,
  nowMs: number,
): AccessClaims | undefined {
  if (!ACCESS_TOKEN_PATTERN.test(token)) return undefined
  const cut = token.lastIndexOf('.')
  const signed = token.slice(0, cut)
  const givenSig = Buffer.from(token.slice(cut + 1), 'ascii')
  const expectedSig = Buffer.from(hmac(key, signed), 'ascii')
  if (expectedSig.length !== givenSig.length || !timingSafeEqual(expectedSig, givenSig)) {
    return undefined
  }
  let parsed: unknown
  try {
    const payload = signed.slice(ACCESS_TOKEN_HEADER.length + 1)
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
  const result = claimsSchema.safeParse(parsed)
  if (!result.success) return undefined
  const claims = result.data
  if (claims.iss !== expected.issuer || claims.aud !== expected.audience) return undefined
  if (claims.exp * 1000 <= nowMs) return undefined
  return claims
}

// The same grant and generation always give the same id, so a grace retry is byte-identical.
export function accessTokenId(key: string, grantId: string, generation: number): string {
  return hmac(key, `${grantId}.${generation}.jti`).slice(0, 22)
}

export function newGrantId(random: (n: number) => Buffer = randomBytes): string {
  return random(16).toString('base64url')
}

export function newRefreshSecret(random: (n: number) => Buffer = randomBytes): string {
  return random(32).toString('base64url')
}

export function deriveNextSecret(
  key: string,
  grantId: string,
  generation: number,
  previous: string,
): string {
  return hmac(key, `${grantId}.${generation}.${previous}`)
}

export function formatRefreshToken(grantId: string, secret: string): string {
  return `${grantId}.${secret}`
}

export function parseRefreshToken(token: string): { grantId: string; secret: string } | undefined {
  const match = REFRESH_TOKEN_PATTERN.exec(token)
  if (!match) return undefined
  return { grantId: match[1]!, secret: match[2]! }
}
