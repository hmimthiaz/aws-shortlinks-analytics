import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import {
  clearCookie,
  ID_COOKIE,
  json,
  LOGIN_COOKIE,
  noContent,
  readCookies,
  redirect,
  REFRESH_COOKIE,
  setCookie,
  type Result,
} from './http.js'
import { errorName } from '../../src/shared/error-name.js'
import { CONNECT_PATH_PATTERN } from '../../src/shared/mcp-oauth.js'
import type { VerifyIdToken } from './id-token.js'
import {
  authorizeUrl,
  createPkce,
  logoutUrl,
  TokenEndpointError,
  TokenRejectedError,
  type OAuthConfig,
  type TokenClient,
} from './oauth.js'
import type { RefreshProfile } from './profile-refresh.js'

const ID_MAX_AGE = 3600
const REFRESH_MAX_AGE = 604800
const LOGIN_MAX_AGE = 600

export interface AuthDeps {
  oauth: OAuthConfig
  tokens: TokenClient
  verifyIdToken: VerifyIdToken
  refreshProfile: RefreshProfile
  random?: (size: number) => Buffer
}

export interface AuthRoutes {
  login(event?: APIGatewayProxyEventV2): Result
  callback(event: APIGatewayProxyEventV2): Promise<Result>
  refresh(event: APIGatewayProxyEventV2): Promise<Result>
  logout(event: APIGatewayProxyEventV2): Promise<Result>
}

type SignInFailure =
  | 'cognito_error'
  | 'bad_query'
  | 'no_login_cookie'
  | 'state_mismatch'
  | 'token_exchange'
  | 'id_token'

const LOGIN_VALUE = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}(\.[A-Za-z0-9_-]{22})?$/
const CONNECT_PREFIX = '/connect?request='

const callbackQuery = z.object({
  code: z.string().min(1).max(2048),
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
})

function signInFailed(reason: SignInFailure): Result {
  console.warn('Sign-in failed', { reason })
  return redirect('/?signin=failed', [clearCookie(LOGIN_COOKIE, 'Lax')])
}

function unauthenticated(): Result {
  return json(401, { error: 'unauthenticated' }, [
    clearCookie(ID_COOKIE, 'Strict'),
    clearCookie(REFRESH_COOKIE, 'Strict'),
  ])
}

function sameState(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

function readLoginCookie(
  event: APIGatewayProxyEventV2,
): { state: string; verifier: string; requestId?: string } | null {
  const value = readCookies(event).get(LOGIN_COOKIE)
  if (!value || !LOGIN_VALUE.test(value)) return null
  const requestId = value.length > 87 ? value.slice(88) : undefined
  return { state: value.slice(0, 43), verifier: value.slice(44, 87), requestId }
}

function returnRequestId(event?: APIGatewayProxyEventV2): string | undefined {
  const value = event?.queryStringParameters?.return
  if (value === undefined || !CONNECT_PATH_PATTERN.test(value)) return undefined
  return value.slice(CONNECT_PREFIX.length)
}

export function createAuthRoutes(deps: AuthDeps): AuthRoutes {
  return {
    login(event) {
      const pkce = createPkce(deps.random)
      const requestId = returnRequestId(event)
      const value = requestId
        ? `${pkce.state}.${pkce.verifier}.${requestId}`
        : `${pkce.state}.${pkce.verifier}`
      return redirect(authorizeUrl(deps.oauth, pkce), [
        setCookie(LOGIN_COOKIE, value, LOGIN_MAX_AGE, 'Lax'),
      ])
    },

    async callback(event) {
      const params = event.queryStringParameters ?? {}
      if (params.error !== undefined) return signInFailed('cognito_error')
      const query = callbackQuery.safeParse(params)
      if (!query.success) return signInFailed('bad_query')
      const login = readLoginCookie(event)
      if (!login) return signInFailed('no_login_cookie')
      if (!sameState(query.data.state, login.state)) return signInFailed('state_mismatch')

      let tokens: { idToken: string; refreshToken: string }
      try {
        tokens = await deps.tokens.exchangeCode(query.data.code, login.verifier)
      } catch (error) {
        if (error instanceof TokenEndpointError) return signInFailed('token_exchange')
        throw error
      }
      const claims = await deps.verifyIdToken(tokens.idToken)
      if (!claims) return signInFailed('id_token')
      try {
        await deps.refreshProfile(claims)
      } catch (error) {
        console.error('Profile refresh failed', { error: errorName(error) })
      }

      return redirect(login.requestId ? `${CONNECT_PREFIX}${login.requestId}` : '/', [
        setCookie(ID_COOKIE, tokens.idToken, ID_MAX_AGE, 'Strict'),
        setCookie(REFRESH_COOKIE, tokens.refreshToken, REFRESH_MAX_AGE, 'Strict'),
        clearCookie(LOGIN_COOKIE, 'Lax'),
      ])
    },

    async refresh(event) {
      const refreshToken = readCookies(event).get(REFRESH_COOKIE)
      if (!refreshToken) return unauthenticated()

      let idToken: string
      try {
        ;({ idToken } = await deps.tokens.refresh(refreshToken))
      } catch (error) {
        if (error instanceof TokenRejectedError) return unauthenticated()
        if (error instanceof TokenEndpointError) {
          console.warn('Refresh unavailable', { reason: error.message })
          return json(503, { error: 'unavailable' })
        }
        throw error
      }
      if (!(await deps.verifyIdToken(idToken))) return unauthenticated()

      return noContent([setCookie(ID_COOKIE, idToken, ID_MAX_AGE, 'Strict')])
    },

    async logout(event) {
      const refreshToken = readCookies(event).get(REFRESH_COOKIE)
      if (refreshToken) {
        try {
          await deps.tokens.revoke(refreshToken)
        } catch {
          console.warn('Revoke failed')
        }
      }
      return json(200, { logoutUrl: logoutUrl(deps.oauth) }, [
        clearCookie(ID_COOKIE, 'Strict'),
        clearCookie(REFRESH_COOKIE, 'Strict'),
      ])
    },
  }
}
