import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'

export interface OAuthConfig {
  authOrigin: string
  clientId: string
  redirectUri: string
  logoutUri: string
}

export interface Pkce {
  state: string
  verifier: string
  challenge: string
}

export function createPkce(random: (size: number) => Buffer = randomBytes): Pkce {
  const state = random(32).toString('base64url')
  const verifier = random(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { state, verifier, challenge }
}

export function authorizeUrl(config: OAuthConfig, pkce: Pkce): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    scope: 'openid email profile',
    state: pkce.state,
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    identity_provider: 'Google',
  })
  return `${config.authOrigin}/oauth2/authorize?${query.toString()}`
}

export function logoutUrl(config: OAuthConfig): string {
  const query = new URLSearchParams({
    client_id: config.clientId,
    logout_uri: config.logoutUri,
  })
  return `${config.authOrigin}/logout?${query.toString()}`
}

export class TokenEndpointError extends Error {}
export class TokenRejectedError extends TokenEndpointError {}

export interface TokenClient {
  exchangeCode(code: string, verifier: string): Promise<{ idToken: string; refreshToken: string }>
  refresh(refreshToken: string): Promise<{ idToken: string }>
  revoke(refreshToken: string): Promise<void>
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>

const tokenResponse = z.object({
  id_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
})
const rejectedBody = z.object({ error: z.literal('invalid_grant') })

export function createTokenClient(
  config: OAuthConfig,
  fetchFn: FetchFn = (url, init) => globalThis.fetch(url, init),
): TokenClient {
  async function post(path: string, body: Record<string, string>): Promise<Response> {
    let response: Response
    try {
      response = await fetchFn(`${config.authOrigin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(body),
        signal: AbortSignal.timeout(5000),
      })
    } catch (cause) {
      throw new TokenEndpointError('Token endpoint unreachable', { cause })
    }
    if (response.ok) return response
    if (response.status === 400) {
      const parsed = rejectedBody.safeParse(await response.json().catch(() => undefined))
      if (parsed.success) throw new TokenRejectedError('Token endpoint rejected the grant')
    }
    throw new TokenEndpointError(`Token endpoint ${response.status}`)
  }

  async function readTokens(response: Response): Promise<z.infer<typeof tokenResponse>> {
    const parsed = tokenResponse.safeParse(await response.json().catch(() => undefined))
    if (!parsed.success) throw new TokenEndpointError('Token endpoint response invalid')
    return parsed.data
  }

  return {
    async exchangeCode(code, verifier) {
      const response = await post('/oauth2/token', {
        grant_type: 'authorization_code',
        client_id: config.clientId,
        code,
        redirect_uri: config.redirectUri,
        code_verifier: verifier,
      })
      const tokens = await readTokens(response)
      if (!tokens.refresh_token) throw new TokenEndpointError('Token endpoint response invalid')
      return { idToken: tokens.id_token, refreshToken: tokens.refresh_token }
    },
    async refresh(refreshToken) {
      const response = await post('/oauth2/token', {
        grant_type: 'refresh_token',
        client_id: config.clientId,
        refresh_token: refreshToken,
      })
      const tokens = await readTokens(response)
      return { idToken: tokens.id_token }
    },
    async revoke(refreshToken) {
      await post('/oauth2/revoke', { token: refreshToken, client_id: config.clientId })
    },
  }
}
