import type { McpSite } from './context.js'
import type { McpResult } from './http.js'

const PROTECTED_RESOURCE_PATHS = [
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
]
const AUTHORIZATION_SERVER_PATH = '/.well-known/oauth-authorization-server'

export const METADATA_PATHS: readonly string[] = [
  ...PROTECTED_RESOURCE_PATHS,
  AUTHORIZATION_SERVER_PATH,
]

const SCOPES = ['links']

const HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'public, max-age=3600',
  'x-content-type-options': 'nosniff',
}

export function protectedResourceMetadata(site: McpSite): Record<string, unknown> {
  const issuer = `https://${site.mcpHost}`
  return {
    resource: `${issuer}/mcp`,
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: SCOPES,
    resource_name: `${site.domain} URL shortener`,
    ...(site.published ? { resource_documentation: `https://${site.domain}/mcp` } : {}),
  }
}

export function authorizationServerMetadata(site: McpSite): Record<string, unknown> {
  const issuer = `https://${site.mcpHost}`
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: SCOPES,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  }
}

export function metadataResponse(
  path: string,
  method: string,
  site: McpSite,
): McpResult | undefined {
  if (!METADATA_PATHS.includes(path)) return undefined
  if (method !== 'GET' && method !== 'HEAD') {
    return {
      statusCode: 405,
      headers: { allow: 'GET, HEAD', 'x-content-type-options': 'nosniff' },
    }
  }
  const document =
    path === AUTHORIZATION_SERVER_PATH
      ? authorizationServerMetadata(site)
      : protectedResourceMetadata(site)
  return { statusCode: 200, headers: { ...HEADERS }, body: JSON.stringify(document) }
}
