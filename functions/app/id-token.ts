import { CognitoJwtVerifier } from 'aws-jwt-verify'
import { FetchError } from 'aws-jwt-verify/error'
import type { Jwks, JwksCache } from 'aws-jwt-verify/jwk'
import { z } from 'zod'
import { errorName } from '../../src/shared/error-name.js'
import { cleanName, cleanPicture } from '../../src/shared/profile.js'

export interface IdClaims {
  sub: string
  email: string
  emailVerified: boolean
  googleSub: string | null
  hd: string | null
  name?: string
  picture?: string
  // Seconds; when the person last signed in with Google, so newer sign-ins win.
  authTime?: number
}

export interface AdminIdentity {
  email: string
  googleSub: string
}

export type VerifyIdToken = (token: string) => Promise<IdClaims | null>

const claimsSchema = z.object({
  sub: z.string().min(1),
  email: z.string().min(3),
  email_verified: z.union([z.boolean(), z.enum(['true', 'false'])]),
  auth_time: z.number().int().positive().optional(),
})

const identitiesSchema = z.array(
  z.looseObject({ providerName: z.string(), userId: z.string().regex(/^\d{1,255}$/) }),
)

export function googleSubOf(identities: unknown): string | null {
  const parsed = identitiesSchema.safeParse(identities)
  if (!parsed.success) return null
  return parsed.data.find((identity) => identity.providerName === 'Google')?.userId ?? null
}

const HD_PATTERN = /^[a-z0-9.-]{1,253}$/

function hdOf(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const hd = value.toLowerCase()
  return HD_PATTERN.test(hd) ? hd : null
}

export function createIdTokenVerifier(
  userPoolId: string,
  clientId: string,
  options: { jwks?: Jwks; jwksCache?: JwksCache } = {},
): VerifyIdToken {
  const props = { userPoolId, tokenUse: 'id' as const, clientId }
  const verifier = options.jwksCache
    ? CognitoJwtVerifier.create(props, { jwksCache: options.jwksCache })
    : CognitoJwtVerifier.create(props)
  if (options.jwks) verifier.cacheJwks(options.jwks)

  return async (token) => {
    try {
      const payload = await verifier.verify(token)
      const claims = claimsSchema.parse(payload)
      const name = cleanName(payload.name)
      const picture = cleanPicture(payload.picture)
      return {
        sub: claims.sub,
        email: claims.email,
        emailVerified: claims.email_verified === true || claims.email_verified === 'true',
        googleSub: googleSubOf(payload.identities),
        hd: hdOf(payload['custom:hd']),
        ...(name === undefined ? {} : { name }),
        ...(picture === undefined ? {} : { picture }),
        ...(claims.auth_time === undefined ? {} : { authTime: claims.auth_time }),
      }
    } catch (error) {
      if (error instanceof FetchError) throw error
      console.warn('ID token rejected', { reason: errorName(error) })
      return null
    }
  }
}

export function adminEmailMatches(claims: IdClaims, adminEmail: string): boolean {
  return claims.emailVerified && claims.email.toLowerCase() === adminEmail.toLowerCase()
}

export function isAdmin(claims: IdClaims, admin: AdminIdentity): boolean {
  return adminEmailMatches(claims, admin.email) && claims.googleSub === admin.googleSub
}
