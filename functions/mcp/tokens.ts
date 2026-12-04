import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

export interface AccessClaims {
  g: string
  s: string
  aud: string
  exp: number
}

export const ACCESS_TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,1024}\.[A-Za-z0-9_-]{43}$/
const REFRESH_TOKEN_PATTERN = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/

const claimsSchema = z.object({
  g: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  s: z.string().regex(/^\d{1,255}$/),
  aud: z.string().max(300),
  exp: z.number().int(),
})

const hmac = (key: string, data: string): string =>
  createHmac('sha256', Buffer.from(key, 'utf8')).update(data, 'ascii').digest('base64url')

export function signAccessToken(claims: AccessClaims, key: string): string {
  const json = JSON.stringify({ g: claims.g, s: claims.s, aud: claims.aud, exp: claims.exp })
  const payload = Buffer.from(json, 'utf8').toString('base64url')
  return `${payload}.${hmac(key, payload)}`
}

export function verifyAccessToken(
  token: string,
  key: string,
  audience: string,
  nowMs: number,
): AccessClaims | undefined {
  if (!ACCESS_TOKEN_PATTERN.test(token)) return undefined
  const [payload, sig] = token.split('.') as [string, string]
  const expected = Buffer.from(hmac(key, payload), 'ascii')
  const given = Buffer.from(sig, 'ascii')
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
  const result = claimsSchema.safeParse(parsed)
  if (!result.success) return undefined
  const claims = result.data
  if (claims.aud !== audience) return undefined
  if (claims.exp * 1000 <= nowMs) return undefined
  return claims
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
