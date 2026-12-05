import { randomBytes } from 'node:crypto'
import { MCP_SCOPE, PENDING_TTL_MS, mcpIssuer, mcpResource } from '../../src/shared/mcp-oauth.js'
import { redirect } from '../app/http.js'
import { MAX_CLIENT_ID_LENGTH, type ClientDocFetcher } from './client-metadata.js'
import { DCR_CLIENT_ID, redirectMatches } from './clients.js'
import type { McpSite } from './context.js'
import { htmlError, type McpResult } from './http.js'
import { BusyError, type CapResult, type PreSignInCaps } from './limits.js'
import type { McpStore } from './mcp-store.js'

export interface AuthorizeDeps {
  site: McpSite
  store: Pick<McpStore, 'getClient' | 'touchClient' | 'putPending'>
  caps: Pick<PreSignInCaps, 'site'>
  fetchClientDoc: ClientDocFetcher
  now: () => number
  random?: (n: number) => Buffer
}

type Query = Record<string, string | undefined>

interface Client {
  clientName: string
  clientDomain: string
  redirectUris: string[]
  registered: boolean
}

const MAX_PARAM_LENGTH = 2048
const MAX_STATE_LENGTH = 1024
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/

const unknownApp = () =>
  htmlError(400, 'Unknown app', 'This app could not be identified. Start again from the app.')

function presentParam(value: string | undefined): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PARAM_LENGTH
}

// Counts AUTHORIZE at most once per request: before an outbound fetch, or once the client and redirect are valid.
class AuthorizeCap {
  result: CapResult | undefined
  constructor(private readonly caps: AuthorizeDeps['caps']) {}

  async count(): Promise<CapResult> {
    this.result ??= await this.caps.site('AUTHORIZE')
    return this.result
  }
}

const tooMany = (message: string) => htmlError(429, 'Too many sign-in requests', message)

async function resolveClient(
  clientId: string,
  redirectUri: string,
  deps: AuthorizeDeps,
  now: number,
  cap: AuthorizeCap,
): Promise<Client | undefined> {
  if (clientId.startsWith('https://')) {
    const result = await deps.fetchClientDoc(clientId, async () => (await cap.count()).ok)
    if (!result.ok) return undefined
    return {
      clientName: result.doc.clientName,
      clientDomain: new URL(clientId).hostname,
      redirectUris: result.doc.redirectUris,
      registered: false,
    }
  }
  if (!DCR_CLIENT_ID.test(clientId)) return undefined
  const client = await deps.store.getClient(clientId, now)
  if (!client) return undefined
  return {
    clientName: client.clientName,
    clientDomain: new URL(redirectUri).hostname,
    redirectUris: client.redirectUris,
    registered: true,
  }
}

function scopeAllowed(scope: string | undefined): boolean {
  if (scope === undefined) return true
  return scope.split(' ').every((token) => token === '' || token === MCP_SCOPE)
}

function requestError(query: Query, resource: string): [string, string] | undefined {
  if (query.response_type !== 'code') {
    return ['unsupported_response_type', 'Only the code response type is supported.']
  }
  if (query.code_challenge_method !== 'S256' || !CODE_CHALLENGE.test(query.code_challenge ?? '')) {
    return ['invalid_request', 'A S256 code challenge is required.']
  }
  if (query.resource !== undefined && query.resource !== resource) {
    return ['invalid_target', 'Unknown resource.']
  }
  if (query.state !== undefined && query.state.length > MAX_STATE_LENGTH) {
    return ['invalid_request', 'state is too long.']
  }
  if (!scopeAllowed(query.scope)) {
    return ['invalid_scope', `Only the ${MCP_SCOPE} scope is supported.`]
  }
  return undefined
}

function errorRedirect(
  redirectUri: string,
  [error, description]: [string, string],
  state: string | undefined,
  issuer: string,
): McpResult {
  const params = new URLSearchParams({ error, error_description: description })
  if (state !== undefined && state.length <= MAX_STATE_LENGTH) params.set('state', state)
  params.set('iss', issuer)
  const separator = redirectUri.includes('?') ? '&' : '?'
  return redirect(`${redirectUri}${separator}${params.toString()}`)
}

export async function authorize(query: Query, deps: AuthorizeDeps): Promise<McpResult> {
  try {
    return await authorizeRequest(query, deps)
  } catch (error) {
    if (error instanceof BusyError) return htmlError(503, 'Busy', 'Busy, try later.')
    throw error
  }
}

async function authorizeRequest(query: Query, deps: AuthorizeDeps): Promise<McpResult> {
  const clientId = query.client_id
  const redirectUri = query.redirect_uri
  if (
    !presentParam(clientId) ||
    !presentParam(redirectUri) ||
    clientId.length > MAX_CLIENT_ID_LENGTH
  ) {
    return htmlError(400, 'Bad request', 'client_id and redirect_uri are required.')
  }

  if (!URL.canParse(redirectUri)) return htmlError(400, 'Bad request', 'redirect_uri is not a URL.')

  const now = deps.now()
  const cap = new AuthorizeCap(deps.caps)
  const client = await resolveClient(clientId, redirectUri, deps, now, cap)
  if (cap.result && !cap.result.ok) return tooMany(cap.result.message)
  if (!client) return unknownApp()
  if (!redirectMatches(client.redirectUris, redirectUri)) {
    return htmlError(
      400,
      'Wrong return address',
      'This app asked to return to an address it did not register.',
    )
  }

  const counted = await cap.count()
  if (!counted.ok) return tooMany(counted.message)

  const resource = mcpResource(deps.site.mcpHost)
  const failure = requestError(query, resource)
  if (failure) return errorRedirect(redirectUri, failure, query.state, mcpIssuer(deps.site.mcpHost))

  if (client.registered) await deps.store.touchClient(clientId, now)
  const random = deps.random ?? randomBytes
  const requestId = random(16).toString('base64url')
  await deps.store.putPending({
    requestId,
    clientId,
    clientName: client.clientName,
    clientDomain: client.clientDomain,
    redirectUri,
    codeChallenge: query.code_challenge as string,
    ...(query.state === undefined ? {} : { state: query.state }),
    resource,
    expiresAt: now + PENDING_TTL_MS,
  })
  return redirect(`${deps.site.appOrigin}/connect?request=${requestId}`)
}
