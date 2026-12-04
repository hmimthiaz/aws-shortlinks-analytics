import { createHash } from 'node:crypto'
import { DAY_MS } from './time.js'

export const MCP_SCOPE = 'links'
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/
export const CONNECT_PATH_PATTERN = /^\/connect\?request=[A-Za-z0-9_-]{22}$/
export const PENDING_TTL_MS = 600_000
export const CODE_TTL_MS = 60_000
export const UNEXCHANGED_GRANT_MS = 600_000
export const REFRESH_TTL_MS = 30 * DAY_MS
export const REFRESH_GRACE_MS = 10_000
export const ACCESS_TTL_SECONDS = 3600
export const PAST_REFRESH_HASHES = 5

export function hashSecret(value: string): string {
  return createHash('sha256').update(value).digest('base64url')
}

export function mcpIssuer(mcpHost: string): string {
  return `https://${mcpHost}`
}

export function mcpResource(mcpHost: string): string {
  return `https://${mcpHost}/mcp`
}

export interface PendingRequest {
  requestId: string
  clientId: string
  clientName: string
  clientDomain: string
  redirectUri: string
  codeChallenge: string
  state?: string
  resource: string
  expiresAt: number
}

export interface AuthCode {
  grantId: string
  googleSub: string
  clientId: string
  redirectUri: string
  codeChallenge: string
  resource: string
  expiresAt: number
}

export interface GrantItem {
  grantId: string
  googleSub: string
  clientId: string
  clientName: string
  clientDomain: string
  slot: number
  createdAt: string
  lastUsedAt?: string
  refreshHash?: string
  refreshGen: number
  pastRefreshHashes?: string[]
  rotatedAt?: number
  expiresAt: number
}
