import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { createApi, type ApiRequest } from './api.js'
import { createAuthRoutes, type AuthRoutes } from './auth.js'
import { liveDocSend } from './dynamo.js'
import {
  errorResult,
  hasCsrfHeader,
  ID_COOKIE,
  json,
  readCookies,
  readJsonBody,
  type Result,
} from './http.js'
import {
  adminEmailMatches,
  createIdTokenVerifier,
  isAdmin,
  type AdminIdentity,
  type IdClaims,
  type VerifyIdToken,
} from './id-token.js'
import { dynamoLinkStore } from './link-store.js'
import { createTokenClient, type OAuthConfig } from './oauth.js'
import { dynamoReadDays } from './stats-reader.js'

export interface AdminDeps {
  admin: AdminIdentity
  verifyIdToken: VerifyIdToken
  auth: AuthRoutes
  api: (req: ApiRequest) => Promise<Result>
}

type Handler = (event: APIGatewayProxyEventV2) => Promise<Result>

const AUTH_PREFIX = '/api/auth/'

function authRoute(
  auth: AuthRoutes,
  method: string,
  path: string,
  event: APIGatewayProxyEventV2,
): Promise<Result> | Result {
  const routes: Record<string, { method: string; run: () => Promise<Result> | Result }> = {
    '/api/auth/login': { method: 'GET', run: () => auth.login() },
    '/api/auth/callback': { method: 'GET', run: () => auth.callback(event) },
    '/api/auth/refresh': { method: 'POST', run: () => auth.refresh(event) },
    '/api/auth/logout': { method: 'POST', run: () => auth.logout(event) },
  }
  const route = Object.hasOwn(routes, path) ? routes[path] : undefined
  if (!route) return errorResult(404, 'not_found')
  if (route.method !== method) return errorResult(405, 'method_not_allowed')
  return route.run()
}

function notApproved(claims: IdClaims, admin: AdminIdentity, path: string, method: string): Result {
  if (method !== 'GET' || path !== '/api/me') return errorResult(403, 'not_approved')
  const showSub = adminEmailMatches(claims, admin.email) && claims.googleSub !== null
  return json(
    403,
    showSub
      ? { error: 'not_approved', email: claims.email, googleSub: claims.googleSub }
      : { error: 'not_approved', email: claims.email },
  )
}

export function createHandler(deps: AdminDeps): Handler {
  async function dispatch(event: APIGatewayProxyEventV2, method: string, path: string) {
    if (method !== 'GET' && !hasCsrfHeader(event)) return errorResult(403, 'csrf_header_missing')
    if (path.startsWith(AUTH_PREFIX)) return authRoute(deps.auth, method, path, event)
    if (!path.startsWith('/api/')) return errorResult(404, 'not_found')

    const token = readCookies(event).get(ID_COOKIE)
    const claims = token ? await deps.verifyIdToken(token) : null
    if (!claims) return errorResult(401, 'unauthenticated')
    if (!isAdmin(claims, deps.admin)) return notApproved(claims, deps.admin, path, method)

    let body: unknown = undefined
    if (method !== 'GET') {
      const parsed = readJsonBody(event)
      if (!parsed.ok) return errorResult(400, 'invalid_request')
      body = parsed.value
    }
    return deps.api({ method, path, query: event.queryStringParameters ?? {}, body, claims })
  }

  return async (event) => {
    const method = event.requestContext.http.method
    const path = event.rawPath
    try {
      return await dispatch(event, method, path)
    } catch (error) {
      console.error('Admin request failed', { method, path, error })
      return errorResult(500, 'internal')
    }
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

function liveDeps(): AdminDeps {
  const send = liveDocSend()
  const adminOrigin = requireEnv('ADMIN_ORIGIN')
  const clientId = requireEnv('USER_POOL_CLIENT_ID')
  const oauth: OAuthConfig = {
    authOrigin: requireEnv('AUTH_ORIGIN'),
    clientId,
    redirectUri: `${adminOrigin}/api/auth/callback`,
    logoutUri: `${adminOrigin}/`,
  }
  const verifyIdToken = createIdTokenVerifier(requireEnv('USER_POOL_ID'), clientId)
  return {
    admin: {
      email: requireEnv('ADMIN_EMAIL'),
      googleSub: process.env.ADMIN_GOOGLE_SUB || undefined,
    },
    verifyIdToken,
    auth: createAuthRoutes({ oauth, tokens: createTokenClient(oauth), verifyIdToken }),
    api: createApi({
      links: dynamoLinkStore(requireEnv('TABLE_NAME'), send),
      readDays: dynamoReadDays(requireEnv('STATS_TABLE_NAME'), send),
      domain: requireEnv('DOMAIN'),
      timeZone: requireEnv('TIME_ZONE'),
      now: () => Date.now(),
    }),
  }
}

let live: Handler | undefined

export const handler: Handler = (event) => {
  live ??= createHandler(liveDeps())
  return live(event)
}
