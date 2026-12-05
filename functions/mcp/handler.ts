import { timingSafeEqual } from 'node:crypto'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { dynamoBlocklistStore } from '../../src/check/blocklist.js'
import { liveLinkChecker } from '../../src/check/live-checker.js'
import { mailNotify } from '../../src/mail/mail-notify.js'
import { liveSesSend, sesMailer } from '../../src/mail/ses-mailer.js'
import { createAddressKeyLoader } from '../../src/shared/address-key.js'
import { isBlockedCode } from '../../src/shared/blocked-codes.js'
import { readBlockedCodes } from '../../src/shared/blocked-codes-file.js'
import { errorName } from '../../src/shared/error-name.js'
import { generateCode } from '../../src/shared/link-code.js'
import { parseSettings } from '../../src/shared/settings.js'
import { liveDocSend } from '../app/dynamo.js'
import { dynamoGrantStore } from '../app/grant-store.js'
import { json } from '../app/http.js'
import { createLinkActions } from '../app/link-actions.js'
import { dynamoLinkStore } from '../app/link-store.js'
import { dynamoMemberQuota } from '../app/member-quota.js'
import { dynamoMemberStore } from '../app/member-store.js'
import { dynamoReadDays } from '../app/stats-reader.js'
import { createGrantCheck } from './actor.js'
import { authorize, type AuthorizeDeps } from './authorize.js'
import { createClientMetadataFetcher, liveMetadataDeps } from './client-metadata.js'
import { register, type RegisterDeps } from './clients.js'
import { mcpSiteFromSettings, type McpSite } from './context.js'
import type { McpResult } from './http.js'
import { createCallCounters, createPreSignInCaps, Memo, WindowLimiter } from './limits.js'
import { mcpEndpoint, type EndpointDeps } from './mcp-endpoint.js'
import { dynamoMcpStore } from './mcp-store.js'
import { metadataResponse } from './metadata.js'
import { createRefusalMetrics, type RefusalMetrics } from './metrics.js'
import { createOriginSecretsLoader } from './origin-secret.js'
import { revoke } from './revoke.js'
import { token, type TokenDeps } from './token.js'

export interface McpHandlerDeps {
  loadOriginSecrets: () => Promise<string[]>
  metrics: RefusalMetrics
  site: McpSite
  endpoint: EndpointDeps
  authorize: AuthorizeDeps
  tokens: TokenDeps
  register: RegisterDeps
}

type Handler = (event: APIGatewayProxyEventV2) => Promise<McpResult>

interface Route {
  name: string
  run: () => Promise<McpResult> | McpResult
}

const ORIGIN_HEADER = 'x-origin-verify'

function originHeader(event: APIGatewayProxyEventV2): string | undefined {
  for (const [name, value] of Object.entries(event.headers ?? {})) {
    if (name.toLowerCase() === ORIGIN_HEADER) return value
  }
  return undefined
}

function matchesAny(presented: string, accepted: readonly string[]): boolean {
  const given = Buffer.from(presented, 'utf8')
  return accepted.some((secret) => {
    const expected = Buffer.from(secret, 'utf8')
    return expected.length === given.length && timingSafeEqual(expected, given)
  })
}

function oauthRoute(
  deps: McpHandlerDeps,
  event: APIGatewayProxyEventV2,
  path: string,
  method: string,
): Route | undefined {
  const routes: Record<string, { method: string; route: Route }> = {
    '/oauth/authorize': {
      method: 'GET',
      route: {
        name: 'authorize',
        run: () => authorize(event.queryStringParameters ?? {}, deps.authorize),
      },
    },
    '/oauth/token': {
      method: 'POST',
      route: { name: 'token', run: () => token(event, deps.tokens) },
    },
    '/oauth/register': {
      method: 'POST',
      route: { name: 'register', run: () => register(event, deps.register) },
    },
    '/oauth/revoke': {
      method: 'POST',
      route: { name: 'revoke', run: () => revoke(event, deps.tokens) },
    },
  }
  const known = Object.hasOwn(routes, path) ? routes[path] : undefined
  if (!known) return undefined
  if (known.method === method) return known.route
  return {
    name: 'method',
    run: () => ({ statusCode: 405, headers: { allow: known.method, 'cache-control': 'no-store' } }),
  }
}

function findRoute(deps: McpHandlerDeps, event: APIGatewayProxyEventV2): Route {
  const method = event.requestContext.http.method
  const path = event.rawPath
  if (path === '/mcp') return { name: 'mcp', run: () => mcpEndpoint(event, deps.endpoint) }
  const metadata = metadataResponse(path, method, deps.site)
  if (metadata) return { name: 'metadata', run: () => metadata }
  return (
    oauthRoute(deps, event, path, method) ?? {
      name: 'not_found',
      run: () => json(404, { error: 'not_found' }),
    }
  )
}

export function createHandler(deps: McpHandlerDeps): Handler {
  return async (event) => {
    let route = 'origin'
    try {
      const presented = originHeader(event)
      if (presented === undefined || !matchesAny(presented, await deps.loadOriginSecrets())) {
        deps.metrics.record('originSecret')
        return json(403, { error: 'forbidden' })
      }
      const matched = findRoute(deps, event)
      route = matched.name
      const result = await matched.run()
      if (route !== 'mcp' && result.statusCode === 429) deps.metrics.record('limit')
      return result
    } catch (error) {
      console.error('MCP request failed', { route, error: errorName(error) })
      return json(500, { error: 'internal' })
    }
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

function liveDeps(): McpHandlerDeps {
  const now = () => Date.now()
  const settings = parseSettings(requireEnv('SETTINGS'))
  const site = mcpSiteFromSettings(settings)
  const tableName = requireEnv('TABLE_NAME')
  const mcpTableName = requireEnv('MCP_TABLE_NAME')
  const send = liveDocSend()
  const mcpSend = liveDocSend(1)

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
  const checkLink = liveLinkChecker({
    settings,
    tableName,
    send,
    fetcherFunction: requireEnv('FETCHER_FUNCTION'),
    webRiskSecret: requireEnv('WEB_RISK_SECRET'),
    notify,
  })
  const members = dynamoMemberStore(tableName, send)
  const blockedCodes = readBlockedCodes(new URL('./blocked-codes.json', import.meta.url))
  const actions = createLinkActions({
    links: dynamoLinkStore(tableName, send, settings.limits, generateCode, (c) =>
      isBlockedCode(blockedCodes, c),
    ),
    quota: dynamoMemberQuota({ tableName, send, limits: settings.limits, timeZone: site.timeZone }),
    readDays: dynamoReadDays(requireEnv('STATS_TABLE_NAME'), send),
    checkLink,
    blocklist: dynamoBlocklistStore(tableName, send),
    blockedCodes,
    settings,
    domain: settings.domain,
    maxRedirectHops: settings.limits.maxRedirectHops,
    timeZone: site.timeZone,
    now,
  })
  const grants = dynamoGrantStore(tableName, send)
  const store = dynamoMcpStore(mcpTableName, mcpSend)
  const fetchClientDoc = createClientMetadataFetcher(liveMetadataDeps(store))
  const capDeps = { tableName: mcpTableName, send: mcpSend, site, now, notify, memo: new Memo(now) }
  const caps = createPreSignInCaps(capDeps)
  const metrics = createRefusalMetrics(settings.domain, now)
  const loadTokenKey = createAddressKeyLoader(requireEnv('MCP_TOKEN_SECRET'))

  return {
    loadOriginSecrets: createOriginSecretsLoader(requireEnv('MCP_ORIGIN_SECRET')),
    metrics,
    site,
    endpoint: {
      site,
      loadTokenKey,
      now,
      grantCheck: createGrantCheck({ grants, members, now }),
      nonCall: new WindowLimiter(30, 60_000, now),
      counters: createCallCounters(capDeps),
      toolDeps: { actions, domain: settings.domain, timeZone: site.timeZone, now },
      serverVersion: requireEnv('MCP_SERVER_VERSION'),
      onRefused: (kind) => metrics.record(kind),
    },
    authorize: { site, store, caps, fetchClientDoc, now },
    tokens: { site, tableName, send, caps, grants, members, loadTokenKey, now },
    register: { store, caps, now },
  }
}

let live: Handler | undefined

export const handler: Handler = (event) => {
  live ??= createHandler(liveDeps())
  return live(event)
}
