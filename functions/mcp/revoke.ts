import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { hashSecret, mcpIssuer, mcpResource, type GrantItem } from '../../src/shared/mcp-oauth.js'
import { json } from '../app/http.js'
import { oauthError, readForm, type McpResult } from './http.js'
import { BusyError, busyOnThrottle } from './limits.js'
import type { TokenDeps } from './token.js'
import {
  ACCESS_TOKEN_PATTERN,
  memberPseudonym,
  parseRefreshToken,
  verifyAccessToken,
} from './tokens.js'

const MAX_TOKEN_LENGTH = 2_100
const BUSY = 'Busy, try later.'

type Target =
  | { kind: 'refresh'; grantId: string; secret: string }
  | { kind: 'access'; grantId: string; sub: string; key: string }

async function classify(token: string, deps: TokenDeps): Promise<Target | undefined> {
  const refresh = parseRefreshToken(token)
  if (refresh) return { kind: 'refresh', ...refresh }
  if (!ACCESS_TOKEN_PATTERN.test(token)) return undefined
  const key = await deps.loadTokenKey()
  const host = deps.site.mcpHost
  const expected = { issuer: mcpIssuer(host), audience: mcpResource(host) }
  const claims = verifyAccessToken(token, key, expected, deps.now())
  return claims ? { kind: 'access', grantId: claims.grant_id, sub: claims.sub, key } : undefined
}

function owns(target: Target, grant: GrantItem, clientId: string): boolean {
  if (grant.clientId !== clientId) return false
  if (target.kind === 'access') return memberPseudonym(target.key, grant.googleSub) === target.sub
  const hash = hashSecret(target.secret)
  return hash === grant.refreshHash || (grant.pastRefreshHashes ?? []).includes(hash)
}

async function revokeTarget(target: Target, clientId: string, deps: TokenDeps) {
  const grant = await busyOnThrottle(deps.grants.get(target.grantId))
  if (!grant || !owns(target, grant, clientId)) return
  await busyOnThrottle(deps.grants.revoke(grant.grantId, grant.googleSub))
}

export async function revoke(event: APIGatewayProxyEventV2, deps: TokenDeps): Promise<McpResult> {
  const form = readForm(event)
  if (!form) return oauthError(400, 'invalid_request', 'The form could not be read.')
  const token = form.get('token')
  if (token === null || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return oauthError(400, 'invalid_request', 'token is required.')
  }
  const clientId = form.get('client_id')
  if (!clientId) return oauthError(400, 'invalid_request', 'client_id is required.')
  const target = await classify(token, deps)
  if (!target) return json(200, {})
  try {
    await revokeTarget(target, clientId, deps)
    return json(200, {})
  } catch (error) {
    if (error instanceof BusyError) return oauthError(503, 'temporarily_unavailable', BUSY)
    throw error
  }
}
