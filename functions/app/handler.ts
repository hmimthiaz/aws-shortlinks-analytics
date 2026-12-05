import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { dynamoBlocklistStore } from '../../src/check/blocklist.js'
import { liveLinkChecker } from '../../src/check/live-checker.js'
import { createRecaptcha } from '../../src/check/recaptcha.js'
import { secretApiKey } from '../../src/check/web-risk.js'
import { mailNotify } from '../../src/mail/mail-notify.js'
import { liveSesSend, sesMailer } from '../../src/mail/ses-mailer.js'
import { createAddressKeyLoader } from '../../src/shared/address-key.js'
import { isBlockedCode } from '../../src/shared/blocked-codes.js'
import { readBlockedCodes } from '../../src/shared/blocked-codes-file.js'
import { errorName } from '../../src/shared/error-name.js'
import { generateCode } from '../../src/shared/link-code.js'
import { contactApiEnabled, parseSettings } from '../../src/shared/settings.js'
import { memberBlocker } from './account-routes.js'
import { createActorResolver, type ResolveActor } from './actor.js'
import { createApi, type ApiRequest } from './api.js'
import { createAuthRoutes, type AuthRoutes } from './auth.js'
import { CONTACT_PATH, createContactRoute } from './contact-route.js'
import { dynamoContactStore } from './contact-store.js'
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
import { createIdTokenVerifier, type AdminIdentity, type VerifyIdToken } from './id-token.js'
import { lambdaStartJob } from './jobs-client.js'
import { dynamoLinkStore } from './link-store.js'
import { dynamoMemberQuota } from './member-quota.js'
import { dynamoInviteStore } from './invite-store.js'
import { dynamoGrantStore } from './grant-store.js'
import { dynamoMemberStore } from './member-store.js'
import { dynamoMessageStore } from './message-store.js'
import { createProfileRefresher } from './profile-refresh.js'
import { dynamoRequestStore } from './request-store.js'
import { createTokenClient, type OAuthConfig } from './oauth.js'
import { dynamoReadDays } from './stats-reader.js'

export interface AppDeps {
  verifyIdToken: VerifyIdToken
  resolveActor: ResolveActor
  auth: AuthRoutes
  api: (req: ApiRequest) => Promise<Result>
  contact?: (event: APIGatewayProxyEventV2) => Promise<Result>
}

type Handler = (event: APIGatewayProxyEventV2) => Promise<Result>

const AUTH_PREFIX = '/api/auth/'

// Fixed words of the app's routes; any other path segment can carry a person's data.
const ROUTE_WORDS = new Set([
  'api',
  'auth',
  'login',
  'callback',
  'refresh',
  'logout',
  'me',
  'account',
  'restore',
  'links',
  'stats',
  'invites',
  'accept',
  'requests',
  'admin',
  'members',
  'block',
  'unblock',
  'blocks',
  'email',
  'sub',
  'approve',
  'reject',
  'blocklist',
  'confirm',
  'reenable',
  'contact',
  'messages',
  'connect',
  'apps',
])

function routeTemplate(path: string): string {
  return path
    .split('/')
    .map((segment) => (segment === '' || ROUTE_WORDS.has(segment) ? segment : ':value'))
    .join('/')
}

function authRoute(
  auth: AuthRoutes,
  method: string,
  path: string,
  event: APIGatewayProxyEventV2,
): Promise<Result> | Result {
  const routes: Record<string, { method: string; run: () => Promise<Result> | Result }> = {
    '/api/auth/login': { method: 'GET', run: () => auth.login(event) },
    '/api/auth/callback': { method: 'GET', run: () => auth.callback(event) },
    '/api/auth/refresh': { method: 'POST', run: () => auth.refresh(event) },
    '/api/auth/logout': { method: 'POST', run: () => auth.logout(event) },
  }
  const route = Object.hasOwn(routes, path) ? routes[path] : undefined
  if (!route) return errorResult(404, 'not_found')
  if (route.method !== method) return errorResult(405, 'method_not_allowed')
  return route.run()
}

export function createHandler(deps: AppDeps): Handler {
  async function dispatch(event: APIGatewayProxyEventV2, method: string, path: string) {
    if (path === CONTACT_PATH)
      return deps.contact ? deps.contact(event) : errorResult(404, 'not_found')
    if (method !== 'GET' && !hasCsrfHeader(event)) return errorResult(403, 'csrf_header_missing')
    if (path.startsWith(AUTH_PREFIX)) return authRoute(deps.auth, method, path, event)
    if (!path.startsWith('/api/')) return errorResult(404, 'not_found')

    const token = readCookies(event).get(ID_COOKIE)
    const claims = token ? await deps.verifyIdToken(token) : null
    if (!claims) return errorResult(401, 'unauthenticated')
    const actor = await deps.resolveActor(claims)
    if (!actor) return json(403, { error: 'not_approved', email: claims.email })

    let body: unknown = undefined
    if (method !== 'GET') {
      const parsed = readJsonBody(event)
      if (!parsed.ok) return errorResult(400, 'invalid_request')
      body = parsed.value
    }
    return deps.api({ method, path, query: event.queryStringParameters ?? {}, body, claims, actor })
  }

  return async (event) => {
    const method = event.requestContext.http.method
    const path = event.rawPath
    try {
      return await dispatch(event, method, path)
    } catch (error) {
      console.error('App request failed', {
        method,
        route: routeTemplate(path),
        error: errorName(error),
      })
      return errorResult(500, 'internal')
    }
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

function liveDeps(): AppDeps {
  const send = liveDocSend()
  const settings = parseSettings(requireEnv('SETTINGS'))
  const appOrigin = requireEnv('APP_ORIGIN')
  const clientId = requireEnv('USER_POOL_CLIENT_ID')
  const oauth: OAuthConfig = {
    authOrigin: requireEnv('AUTH_ORIGIN'),
    clientId,
    redirectUri: `${appOrigin}/api/auth/callback`,
    logoutUri: `${appOrigin}/`,
  }
  const verifyIdToken = createIdTokenVerifier(requireEnv('USER_POOL_ID'), clientId)
  const admin: AdminIdentity = {
    email: requireEnv('ADMIN_EMAIL'),
    googleSub: requireEnv('ADMIN_GOOGLE_SUB'),
  }
  const now = () => Date.now()
  const members = dynamoMemberStore(requireEnv('TABLE_NAME'), send)
  const requests = dynamoRequestStore(requireEnv('TABLE_NAME'), send)
  const invites = dynamoInviteStore(requireEnv('TABLE_NAME'), send, settings)
  const mailer = sesMailer(
    {
      mailFrom: settings.mailFrom,
      fromName: settings.domain,
      configurationSetName: requireEnv('MAIL_CONFIG_SET'),
      emailsEnabled: settings.emailsEnabled,
    },
    liveSesSend(),
  )
  const notify = mailNotify(mailer, requireEnv('ALERT_EMAIL'), settings.domain)
  const loadAddressKey = createAddressKeyLoader(requireEnv('ADDRESS_KEY_SECRET'))
  const blockedCodes = readBlockedCodes(new URL('./blocked-codes.json', import.meta.url))
  return {
    verifyIdToken,
    resolveActor: createActorResolver({
      admin,
      members,
      requests,
      settings,
      now,
      blockMember: memberBlocker({
        members,
        invites,
        tableName: requireEnv('TABLE_NAME'),
        send,
        now,
      }).blockAtSignIn,
    }),
    auth: createAuthRoutes({
      oauth,
      tokens: createTokenClient(oauth),
      verifyIdToken,
      refreshProfile: createProfileRefresher({
        members,
        requests,
        admin,
        loadAddressKey,
        tableName: requireEnv('TABLE_NAME'),
        now,
      }),
    }),
    api: createApi({
      links: dynamoLinkStore(requireEnv('TABLE_NAME'), send, settings.limits, generateCode, (c) =>
        isBlockedCode(blockedCodes, c),
      ),
      quota: dynamoMemberQuota({
        tableName: requireEnv('TABLE_NAME'),
        send,
        limits: settings.limits,
        timeZone: requireEnv('TIME_ZONE'),
      }),
      readDays: dynamoReadDays(requireEnv('STATS_TABLE_NAME'), send),
      checkLink: liveLinkChecker({
        settings,
        tableName: requireEnv('TABLE_NAME'),
        send,
        fetcherFunction: requireEnv('FETCHER_FUNCTION'),
        webRiskSecret: requireEnv('WEB_RISK_SECRET'),
        notify,
      }),
      blocklist: dynamoBlocklistStore(requireEnv('TABLE_NAME'), send),
      blockedCodes,
      startJob: lambdaStartJob(requireEnv('JOBS_FUNCTION')),
      requests,
      messages: dynamoMessageStore(requireEnv('TABLE_NAME'), send),
      invites,
      members,
      tableName: requireEnv('TABLE_NAME'),
      send,
      mcpTableName: process.env.MCP_TABLE_NAME,
      grants: dynamoGrantStore(requireEnv('TABLE_NAME'), send),
      mailer,
      loadAddressKey,
      admin,
      settings,
      domain: requireEnv('DOMAIN'),
      maxRedirectHops: settings.limits.maxRedirectHops,
      timeZone: requireEnv('TIME_ZONE'),
      now,
    }),
    ...(contactApiEnabled(settings) && {
      contact: createContactRoute({
        settings,
        store: dynamoContactStore({
          tableName: requireEnv('TABLE_NAME'),
          send,
          timeZone: requireEnv('TIME_ZONE'),
          limits: settings.limits,
        }),
        recaptcha: createRecaptcha({
          ...settings.recaptcha,
          hostname: settings.domain,
          apiKey: secretApiKey(requireEnv('RECAPTCHA_SECRET'), 3000),
        }),
        mailer,
        now,
      }),
    }),
  }
}

let live: Handler | undefined

export const handler: Handler = (event) => {
  live ??= createHandler(liveDeps())
  return live(event)
}
