import { describe, expect, it } from 'vitest'
import type { McpSite } from '../functions/mcp/context.js'
import {
  authorizationServerMetadata,
  METADATA_PATHS,
  metadataResponse,
  protectedResourceMetadata,
} from '../functions/mcp/metadata.js'

const site = (published: boolean) =>
  ({ domain: 'example.com', mcpHost: 'mcp.example.com', published }) as McpSite

const base = {
  resource: 'https://mcp.example.com/mcp',
  authorization_servers: ['https://mcp.example.com'],
  bearer_methods_supported: ['header'],
  scopes_supported: ['links'],
  resource_name: 'example.com URL shortener',
}

describe('protectedResourceMetadata', () => {
  it('includes documentation when published', () => {
    expect(protectedResourceMetadata(site(true))).toEqual({
      ...base,
      resource_documentation: 'https://example.com/mcp',
    })
  })

  it('omits documentation when unpublished', () => {
    expect(protectedResourceMetadata(site(false))).toEqual(base)
  })
})

describe('authorizationServerMetadata', () => {
  it('matches the pinned document', () => {
    expect(authorizationServerMetadata(site(true))).toEqual({
      issuer: 'https://mcp.example.com',
      authorization_endpoint: 'https://mcp.example.com/oauth/authorize',
      token_endpoint: 'https://mcp.example.com/oauth/token',
      registration_endpoint: 'https://mcp.example.com/oauth/register',
      revocation_endpoint: 'https://mcp.example.com/oauth/revoke',
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['links'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    })
  })
})

describe('metadataResponse', () => {
  it('answers every listed path', () => {
    for (const path of METADATA_PATHS) {
      expect(metadataResponse(path, 'GET', site(true))?.statusCode).toBe(200)
    }
    expect(METADATA_PATHS).toHaveLength(3)
  })

  it('serves GET with the pinned headers', () => {
    const result = metadataResponse('/.well-known/oauth-protected-resource/mcp', 'GET', site(true))
    expect(result?.statusCode).toBe(200)
    expect(result?.headers).toEqual({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    })
  })

  it('serves identical bodies on both protected-resource paths', () => {
    const a = metadataResponse('/.well-known/oauth-protected-resource', 'GET', site(true))
    const b = metadataResponse('/.well-known/oauth-protected-resource/mcp', 'GET', site(true))
    expect(a?.body).toBe(b?.body)
  })

  it('serves the authorization server document', () => {
    const result = metadataResponse('/.well-known/oauth-authorization-server', 'HEAD', site(true))
    expect(result?.statusCode).toBe(200)
  })

  it('rejects other methods with 405', () => {
    const result = metadataResponse('/.well-known/oauth-protected-resource/mcp', 'POST', site(true))
    expect(result?.statusCode).toBe(405)
    expect(result?.headers?.allow).toBe('GET, HEAD')
  })

  it('returns undefined for other paths', () => {
    expect(metadataResponse('/.well-known/other', 'GET', site(true))).toBeUndefined()
  })
})
