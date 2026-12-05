import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { hashSecret, mcpResource, type GrantItem } from '../../src/shared/mcp-oauth.js'
import { json } from '../app/http.js'
import { oauthError, readForm, type McpResult } from './http.js'
import { BusyError, busyOnThrottle, type CapResult } from './limits.js'
import type { TokenDeps } from './token.js'
import { ACCESS_TOKEN_PATTERN, parseRefreshToken, verifyAccessToken } from './tokens.js'

const MAX_TOKEN_LENGTH = 2048
const BUSY = 'Busy, try later.'

type Target =
  | { kind: 'refresh'; grantId: string; secret: string }
  | { kind: 'access'; grantId: string; googleSub: string }

const capRefused = (cap: Extract<CapResult, { ok: false }>) =>
  oauthError(429, 'temporarily_unavailable', cap.message)

async function classify(token: string, deps: TokenDeps): Promise<Target | undefined> {
  const refresh = parseRefreshToken(token)
  if (refresh) return { kind: 'refresh', ...refresh }
  if (!ACCESS_TOKEN_PATTERN.test(token)) return undefined
  const key = await deps.loadTokenKey()
  const claims = verifyAccessToken(token, key, mcpResource(deps.site.mcpHost), deps.now())
  return claims ? { kind: 'access', grantId: claims.g, googleSub: claims.s } : undefined
}

function owns(target: Target, grant: GrantItem, clientId: string | null): boolean {
  if (grant.clientId !== clientId) return false
  if (target.kind === 'access') return grant.googleSub === target.googleSub
  const hash = hashSecret(target.secret)
  return hash === grant.refreshHash || (grant.pastRefreshHashes ?? []).includes(hash)
}

async function revokeTarget(target: Target, clientId: string | null, deps: TokenDeps) {
  const warm = deps.caps.warm(target.grantId)
  if (warm && !warm.ok) return capRefused(warm)
  const grantCap = await deps.caps.grantHour(target.grantId)
  if (!grantCap.ok) return capRefused(grantCap)

  const grant = await busyOnThrottle(deps.grants.get(target.grantId))
  if (!grant || !owns(target, grant, clientId)) return undefined
  const siteCap = await deps.caps.site('TOKEN')
  if (!siteCap.ok) return capRefused(siteCap)
  await busyOnThrottle(deps.grants.revoke(grant.grantId, grant.googleSub))
  return undefined
}

export async function revoke(event: APIGatewayProxyEventV2, deps: TokenDeps): Promise<McpResult> {
  const form = readForm(event)
  if (!form) return oauthError(400, 'invalid_request', 'The form could not be read.')
  const token = form.get('token')
  if (token === null || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return oauthError(400, 'invalid_request', 'token is required.')
  }
  const target = await classify(token, deps)
  if (!target) return json(200, {})
  try {
    const refused = await revokeTarget(target, form.get('client_id'), deps)
    return refused ?? json(200, {})
  } catch (error) {
    if (error instanceof BusyError) return oauthError(503, 'temporarily_unavailable', BUSY)
    throw error
  }
}
