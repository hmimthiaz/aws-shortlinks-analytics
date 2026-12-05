import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { mcpIssuer, mcpResource } from '../../src/shared/mcp-oauth.js'
import { json, readJsonBody } from '../app/http.js'
import type { McpActor } from './actor.js'
import type { McpSite } from './context.js'
import type { McpResult } from './http.js'
import { BusyError, type CallCounters, type WindowLimiter } from './limits.js'
import { handleRpc, parseRpc, protocolGate, type RpcEra } from './rpc.js'
import { createTools, STATS_TOOL, type ToolDeps } from './tools.js'
import { verifyAccessToken, type AccessClaims } from './tokens.js'

export interface EndpointDeps {
  site: McpSite
  loadTokenKey: () => Promise<string>
  now: () => number
  grantCheck: (claims: AccessClaims, key: string) => Promise<McpActor | undefined>
  nonCall: WindowLimiter
  counters: CallCounters
  toolDeps: ToolDeps
  serverVersion: string
  onRefused?: (kind: 'origin' | 'token' | 'limit' | 'busy') => void
}

const MAX_BODY_BYTES = 8_192
const PARSE_ERROR = -32700
const TOO_MANY_REQUESTS = -32000
const BEARER = /^Bearer +(\S+)$/i
const BUSY = 'Busy, try later.'

const RPC_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' }

function rpcReply(id: string | number | null, payload: object, statusCode = 200): McpResult {
  return {
    statusCode,
    headers: { ...RPC_HEADERS },
    body: JSON.stringify({ jsonrpc: '2.0', id, ...payload }),
  }
}

function lowerCaseHeaders(event: APIGatewayProxyEventV2): Record<string, string | undefined> {
  const headers: Record<string, string | undefined> = {}
  for (const [name, value] of Object.entries(event.headers ?? {})) {
    headers[name.toLowerCase()] = value
  }
  return headers
}

function toolName(params: unknown): string | undefined {
  if (typeof params !== 'object' || params === null) return undefined
  const name = (params as Record<string, unknown>).name
  return typeof name === 'string' ? name : undefined
}

export async function mcpEndpoint(
  event: APIGatewayProxyEventV2,
  deps: EndpointDeps,
): Promise<McpResult> {
  const { site, onRefused } = deps
  if (event.requestContext.http.method !== 'POST') {
    return { statusCode: 405, headers: { allow: 'POST', 'cache-control': 'no-store' } }
  }
  const headers = lowerCaseHeaders(event)

  const origin = headers.origin
  if (origin !== undefined && origin !== `https://${site.mcpHost}`) {
    onRefused?.('origin')
    return json(403, { error: 'forbidden_origin' })
  }

  const invalidToken = (): McpResult => {
    onRefused?.('token')
    const result = json(401, { error: 'invalid_token' })
    return {
      ...result,
      headers: {
        ...result.headers,
        'www-authenticate': `Bearer resource_metadata="https://${site.mcpHost}/.well-known/oauth-protected-resource"`,
      },
    }
  }
  const token = BEARER.exec(headers.authorization ?? '')?.[1]
  if (token === undefined) return invalidToken()
  const key = await deps.loadTokenKey()
  const claims = verifyAccessToken(
    token,
    key,
    { issuer: mcpIssuer(site.mcpHost), audience: mcpResource(site.mcpHost) },
    deps.now(),
  )
  if (!claims) return invalidToken()

  const body = readJsonBody(event, MAX_BODY_BYTES)
  if (!body.ok) return rpcReply(null, { error: { code: PARSE_ERROR, message: 'Parse error' } }, 400)
  const parsed = parseRpc(body.value)
  if (!parsed.ok) return parsed.result
  const message = parsed.message

  const gate = protocolGate(headers, message)
  if (!gate.ok) return gate.result
  const era: RpcEra = gate.era
  const id = message.id ?? null
  const isCall = message.method === 'tools/call'

  if (!isCall && !deps.nonCall.take(claims.grant_id)) {
    onRefused?.('limit')
    return rpcReply(
      id,
      {
        error: {
          code: TOO_MANY_REQUESTS,
          message: 'Too many requests for this connection. Try again in a minute.',
        },
      },
      429,
    )
  }

  const refusedCall = (text: string): McpResult => {
    const result = { content: [{ type: 'text', text }], isError: true }
    return rpcReply(id, {
      result: era === 'modern' ? { resultType: 'complete', ...result } : result,
    })
  }
  const isStats = toolName(message.params) === STATS_TOOL

  if (isCall) {
    const blocked = deps.counters.blocked(claims.sub, isStats)
    if (blocked && !blocked.ok) {
      onRefused?.('limit')
      return refusedCall(blocked.message)
    }
  }

  const actor = await deps.grantCheck(claims, key)
  if (!actor) return invalidToken()

  if (isCall) {
    try {
      const counted = await deps.counters.count(claims.sub, actor.googleSub, isStats)
      if (!counted.ok) {
        onRefused?.('limit')
        return refusedCall(counted.message)
      }
    } catch (error) {
      if (!(error instanceof BusyError)) throw error
      onRefused?.('busy')
      return refusedCall(BUSY)
    }
  }

  return handleRpc(
    message,
    {
      domain: site.domain,
      published: site.published,
      serverVersion: deps.serverVersion,
      tools: createTools(deps.toolDeps, actor),
    },
    era,
  )
}
