import { describe, expect, it } from 'vitest'
import * as o from '../src/shared/mcp-oauth.js'
import type { AuthCode, GrantItem, PendingRequest } from '../src/shared/mcp-oauth.js'

describe('mcp oauth', () => {
  it('hashes and builds urls', () => {
    expect(o.hashSecret('abc')).toBe('ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0')
    expect(o.mcpResource('mcp.example.com')).toBe('https://mcp.example.com/mcp')
    expect(o.mcpIssuer('mcp.example.com')).toBe('https://mcp.example.com')
  })

  it('pins the constants', () => {
    expect(o.MCP_SCOPE).toBe('links')
    expect(o.PAST_REFRESH_HASHES).toBe(5)
    expect(o.PENDING_TTL_MS).toBe(600_000)
    expect(o.CODE_TTL_MS).toBe(60_000)
    expect(o.UNEXCHANGED_GRANT_MS).toBe(600_000)
    expect(o.REFRESH_TTL_MS).toBe(2_592_000_000)
    expect(o.REFRESH_GRACE_MS).toBe(10_000)
    expect(o.ACCESS_TTL_SECONDS).toBe(3600)
  })

  it('matches the connect path and request id', () => {
    const id = 'a'.repeat(22)
    expect(o.CONNECT_PATH_PATTERN.test(`/connect?request=${id}`)).toBe(true)
    expect(o.CONNECT_PATH_PATTERN.test(`/connect?request=${'a'.repeat(21)}`)).toBe(false)
    expect(o.CONNECT_PATH_PATTERN.test(`/connect?request=${'a'.repeat(23)}`)).toBe(false)
    expect(o.CONNECT_PATH_PATTERN.test(`/connect?request=${id}&x=1`)).toBe(false)
    expect(o.REQUEST_ID_PATTERN.test(id)).toBe(true)
    expect(o.REQUEST_ID_PATTERN.test('a'.repeat(21))).toBe(false)
    expect(o.REQUEST_ID_PATTERN.test('a'.repeat(21) + '.')).toBe(false)
  })

  it('types the shapes', () => {
    const pending: PendingRequest = {
      requestId: 'r',
      clientId: 'c',
      clientName: 'n',
      clientDomain: 'd',
      redirectUri: 'u',
      codeChallenge: 'x',
      resource: 'res',
      expiresAt: 1,
    }
    const code: AuthCode = {
      grantId: 'g',
      googleSub: '42',
      clientId: 'c',
      redirectUri: 'u',
      codeChallenge: 'x',
      resource: 'res',
      expiresAt: 1,
    }
    const grant: GrantItem = {
      grantId: 'g',
      googleSub: '42',
      clientId: 'c',
      clientName: 'n',
      clientDomain: 'd',
      slot: 0,
      createdAt: 'T',
      refreshGen: 0,
      expiresAt: 1,
    }
    expect([pending.requestId, code.grantId, grant.grantId]).toEqual(['r', 'g', 'g'])
  })
})
