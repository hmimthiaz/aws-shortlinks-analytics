import { randomBytes } from 'node:crypto'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { json, readJsonBody } from '../app/http.js'
import { oauthError, type McpResult } from './http.js'
import { BusyError, type PreSignInCaps } from './limits.js'
import type { McpStore } from './mcp-store.js'

export const DCR_CLIENT_ID = /^dcr_[A-Za-z0-9_-]{22}$/

const MAX_URI_LENGTH = 2048
const MAX_REDIRECT_URIS = 5
const MAX_NAME_LENGTH = 80
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1'])
const LOOPBACK_URI = /^http:\/\/(localhost|127\.0\.0\.1)(?::\d+)?([/?].*)?$/
const GRANT_TYPES = ['authorization_code', 'refresh_token']
const RESPONSE_TYPES = ['code']

export function redirectUriAllowed(uri: string): boolean {
  if (uri.length > MAX_URI_LENGTH || uri.includes('#') || /[\s\p{Cc}]/u.test(uri)) {
    return false
  }
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return false
  }
  if (url.username || url.password || !url.hostname) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname) && LOOPBACK_URI.test(uri)
}

function loopbackMatches(registered: string, presented: string): boolean {
  const want = LOOPBACK_URI.exec(registered)
  const got = LOOPBACK_URI.exec(presented)
  if (!want || !got) return false
  return want[1] === got[1] && (want[2] ?? '') === (got[2] ?? '')
}

export function redirectMatches(registered: readonly string[], presented: string): boolean {
  if (!redirectUriAllowed(presented)) return false
  return registered.some((uri) => uri === presented || loopbackMatches(uri, presented))
}

export function cleanClientName(raw: unknown, fallbackHost: string): string {
  if (typeof raw !== 'string') return fallbackHost
  const cleaned = raw
    .replace(/\p{Cc}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  const capped = Array.from(cleaned).slice(0, MAX_NAME_LENGTH).join('').trimEnd()
  return capped || fallbackHost
}

export interface RegisterDeps {
  store: Pick<McpStore, 'putClient'>
  caps: Pick<PreSignInCaps, 'site'>
  now: () => number
  random?: (n: number) => Buffer
}

interface Metadata {
  redirectUris: string[]
  clientName: unknown
}

type Parsed = { ok: true; value: Metadata } | { ok: false; result: McpResult }

const badMetadata = (description: string): Parsed => ({
  ok: false,
  result: oauthError(400, 'invalid_client_metadata', description),
})

function isSubsetOf(value: unknown, allowed: readonly string[]): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.every((item) => typeof item === 'string' && allowed.includes(item)))
  )
}

function parseMetadata(event: APIGatewayProxyEventV2): Parsed {
  const read = readJsonBody(event)
  const body = read.ok ? read.value : undefined
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return badMetadata('Body must be a JSON object.')
  }
  const fields = body as Record<string, unknown>
  const uris = fields.redirect_uris
  if (
    !Array.isArray(uris) ||
    uris.length < 1 ||
    uris.length > MAX_REDIRECT_URIS ||
    !uris.every((uri) => typeof uri === 'string')
  ) {
    return badMetadata('redirect_uris must list 1 to 5 addresses.')
  }
  if (fields.client_name !== undefined && typeof fields.client_name !== 'string') {
    return badMetadata('client_name must be a string.')
  }
  if (
    fields.token_endpoint_auth_method !== undefined &&
    fields.token_endpoint_auth_method !== 'none'
  ) {
    return badMetadata('token_endpoint_auth_method must be none.')
  }
  if (!isSubsetOf(fields.grant_types, GRANT_TYPES)) {
    return badMetadata('grant_types may only be authorization_code and refresh_token.')
  }
  if (!isSubsetOf(fields.response_types, RESPONSE_TYPES)) {
    return badMetadata('response_types may only be code.')
  }
  if (!uris.every(redirectUriAllowed)) {
    return { ok: false, result: oauthError(400, 'invalid_redirect_uri') }
  }
  return { ok: true, value: { redirectUris: uris, clientName: fields.client_name } }
}

export async function register(
  event: APIGatewayProxyEventV2,
  deps: RegisterDeps,
): Promise<McpResult> {
  try {
    return await registerClient(event, deps)
  } catch (error) {
    if (error instanceof BusyError) {
      return oauthError(503, 'temporarily_unavailable', 'Busy, try later.')
    }
    throw error
  }
}

async function registerClient(
  event: APIGatewayProxyEventV2,
  deps: RegisterDeps,
): Promise<McpResult> {
  const parsed = parseMetadata(event)
  if (!parsed.ok) return parsed.result

  const cap = await deps.caps.site('REGISTER')
  if (!cap.ok) return oauthError(429, 'temporarily_unavailable', cap.message)

  const { redirectUris } = parsed.value
  const firstHost = new URL(redirectUris[0] as string).hostname
  const clientName = cleanClientName(parsed.value.clientName, firstHost)
  const random = deps.random ?? randomBytes
  const clientId = `dcr_${random(16).toString('base64url')}`
  const now = deps.now()

  await deps.store.putClient(
    { clientId, clientName, redirectUris, createdAt: new Date(now).toISOString() },
    now,
  )
  return json(201, {
    client_id: clientId,
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: GRANT_TYPES,
    response_types: RESPONSE_TYPES,
    token_endpoint_auth_method: 'none',
    client_id_issued_at: Math.floor(now / 1000),
  })
}
