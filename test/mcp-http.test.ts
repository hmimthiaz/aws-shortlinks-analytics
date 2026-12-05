import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { describe, expect, it } from 'vitest'
import { htmlError, oauthError, readForm, type McpResult } from '../functions/mcp/http.js'

function event(parts: Record<string, unknown> = {}): APIGatewayProxyEventV2 {
  return {
    rawPath: '/',
    requestContext: { http: { method: 'POST' } },
    ...parts,
  } as unknown as APIGatewayProxyEventV2
}

describe('oauthError', () => {
  it('returns the OAuth error shape, with the description only when given', () => {
    const bare: McpResult = oauthError(400, 'invalid_request')
    expect(bare.statusCode).toBe(400)
    expect(JSON.parse(bare.body ?? '')).toEqual({ error: 'invalid_request' })
    const described = oauthError(429, 'temporarily_unavailable', 'Try later.')
    expect(JSON.parse(described.body ?? '')).toEqual({
      error: 'temporarily_unavailable',
      error_description: 'Try later.',
    })
    expect(described.headers?.['cache-control']).toBe('no-store')
  })
})

describe('htmlError', () => {
  it('escapes the title and text and locks the page down', () => {
    const result = htmlError(400, '<b>', 'x & "y"')
    expect(result.statusCode).toBe(400)
    expect(result.body).toContain('&lt;b&gt;')
    expect(result.body).not.toContain('<b>')
    expect(result.body).toContain('x &amp; &quot;y&quot;')
    expect(result.headers).toMatchObject({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    expect(String(result.headers?.['content-security-policy'])).toContain("default-src 'none'")
  })
})

describe('readForm', () => {
  it('parses a urlencoded body', () => {
    const form = readForm(event({ body: 'a=1&b=two+words' }))
    expect(form?.get('a')).toBe('1')
    expect(form?.get('b')).toBe('two words')
  })

  it('decodes a base64 body', () => {
    const body = Buffer.from('grant_type=refresh_token').toString('base64')
    expect(readForm(event({ body, isBase64Encoded: true }))?.get('grant_type')).toBe(
      'refresh_token',
    )
  })

  it('returns an empty form for no body', () => {
    expect([...(readForm(event()) ?? [1])]).toEqual([])
  })

  it('refuses a parameter sent twice', () => {
    expect(readForm(event({ body: 'a=1&b=2&a=1' }))).toBeUndefined()
  })

  it('refuses a body over 8 KB', () => {
    expect(readForm(event({ body: `a=${'x'.repeat(9 * 1024)}` }))).toBeUndefined()
  })
})
