import { describe, expect, it, vi } from 'vitest'
import { authorize, type AuthorizeDeps } from '../functions/mcp/authorize.js'
import {
  createClientMetadataFetcher,
  type ClientDocResult,
} from '../functions/mcp/client-metadata.js'
import type { McpSite } from '../functions/mcp/context.js'
import { BusyError, type CapResult } from '../functions/mcp/limits.js'
import type { RegisteredClient } from '../functions/mcp/mcp-store.js'

const NOW = Date.UTC(2026, 11, 5, 10, 0, 0)
const DCR_ID = `dcr_${'a'.repeat(22)}`
const CHALLENGE = 'b'.repeat(43)

const site = { mcpHost: 'mcp.example.com', appOrigin: 'https://app.example.com' } as McpSite

const dcrClient: RegisteredClient = {
  clientId: DCR_ID,
  clientName: 'Example App',
  redirectUris: ['https://app.example.org/cb'],
  createdAt: new Date(NOW).toISOString(),
  expiresAt: NOW + 1000,
}

function deps(
  options: {
    cap?: CapResult
    client?: RegisteredClient | undefined
    doc?: ClientDocResult
  } = {},
) {
  const client = 'client' in options ? options.client : dcrClient
  const getClient = vi.fn<(id: string) => Promise<RegisteredClient | undefined>>(() =>
    Promise.resolve(client),
  )
  const touchClient = vi.fn(() => Promise.resolve())
  const putPending = vi.fn(() => Promise.resolve())
  const cap: CapResult = options.cap ?? { ok: true }
  const site_ = vi.fn(() => Promise.resolve(cap))
  const doc: ClientDocResult = options.doc ?? { ok: false, reason: 'bad_url' }
  const fetchClientDoc = vi.fn(() => Promise.resolve(doc))
  const value: AuthorizeDeps = {
    site,
    store: { getClient, touchClient, putPending },
    caps: { site: site_ },
    fetchClientDoc,
    now: () => NOW,
  }
  return { value, getClient, touchClient, putPending, capSite: site_, fetchClientDoc }
}

function query(overrides: Record<string, string | undefined> = {}) {
  return {
    response_type: 'code',
    client_id: DCR_ID,
    redirect_uri: 'https://app.example.org/cb',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    state: 's1',
    ...overrides,
  }
}

const location = (headers: unknown) => (headers as Record<string, string>)?.location

describe('authorize', () => {
  it('stores the request and sends the browser to the app connect page', async () => {
    const d = deps()
    const result = await authorize(query(), d.value)
    expect(result.statusCode).toBe(302)
    expect(location(result.headers)).toMatch(
      /^https:\/\/app\.example\.com\/connect\?request=[A-Za-z0-9_-]{22}$/,
    )
    expect(result.headers?.['cache-control']).toBe('no-store')
    expect(d.touchClient).toHaveBeenCalledWith(DCR_ID, NOW)
    expect(d.putPending).toHaveBeenCalledTimes(1)
    const item = d.putPending.mock.calls[0]?.[0 as never] as unknown as Record<string, unknown>
    expect(item).toMatchObject({
      clientId: DCR_ID,
      clientName: 'Example App',
      clientDomain: 'app.example.org',
      redirectUri: 'https://app.example.org/cb',
      codeChallenge: CHALLENGE,
      state: 's1',
      resource: 'https://mcp.example.com/mcp',
      expiresAt: NOW + 600_000,
    })
    expect(location(result.headers)).toContain(`request=${String(item.requestId)}`)
  })

  it('accepts a 512-character https client id and refuses 513 without a lookup', async () => {
    const clientId = `https://tool.example.net/${'a'.repeat(512 - 25)}`
    expect(clientId).toHaveLength(512)
    const d = deps({
      doc: {
        ok: true,
        doc: { clientId, clientName: 'Tool', redirectUris: ['https://tool.example.net/cb'] },
      },
    })
    const ok = await authorize(
      query({ client_id: clientId, redirect_uri: 'https://tool.example.net/cb' }),
      d.value,
    )
    expect(ok.statusCode).toBe(302)
    const long = await authorize(
      query({ client_id: `${clientId}a`, redirect_uri: 'https://tool.example.net/cb' }),
      d.value,
    )
    expect(long.statusCode).toBe(400)
    expect(d.fetchClientDoc).toHaveBeenCalledTimes(1)
  })

  it('uses the metadata document for https client ids', async () => {
    const clientId = 'https://tool.example.net/client.json'
    const d = deps({
      doc: {
        ok: true,
        doc: { clientId, clientName: 'Tool', redirectUris: ['https://tool.example.net/cb'] },
      },
    })
    const result = await authorize(
      query({ client_id: clientId, redirect_uri: 'https://tool.example.net/cb' }),
      d.value,
    )
    expect(result.statusCode).toBe(302)
    expect(d.fetchClientDoc).toHaveBeenCalledWith(clientId, expect.any(Function))
    expect(d.getClient).not.toHaveBeenCalled()
    expect(d.touchClient).not.toHaveBeenCalled()
    expect(d.putPending.mock.calls[0]?.[0 as never]).toMatchObject({
      clientName: 'Tool',
      clientDomain: 'tool.example.net',
    })
  })

  it('refuses a wrong redirect without redirecting', async () => {
    const d = deps()
    const result = await authorize(query({ redirect_uri: 'https://evil.example/cb' }), d.value)
    expect(result.statusCode).toBe(400)
    expect(result.headers?.['content-type']).toContain('text/html')
    expect(result.body).toContain('Wrong return address')
    expect(location(result.headers)).toBeUndefined()
    expect(d.putPending).not.toHaveBeenCalled()
  })

  it.each([
    ['missing client_id', { client_id: undefined }],
    ['missing redirect_uri', { redirect_uri: undefined }],
    ['overlong client_id', { client_id: `https://x.example/${'a'.repeat(513 - 18)}` }],
    ['unknown client id format', { client_id: 'something-else' }],
  ])('refuses %s with an HTML page', async (_label, overrides) => {
    const d = deps()
    const result = await authorize(query(overrides), d.value)
    expect(result.statusCode).toBe(400)
    expect(location(result.headers)).toBeUndefined()
    expect(d.putPending).not.toHaveBeenCalled()
  })

  it('refuses an unknown metadata-document client without redirecting', async () => {
    const d = deps({ doc: { ok: false, reason: 'not_public' } })
    const result = await authorize(
      query({ client_id: 'https://tool.example.net/client.json' }),
      d.value,
    )
    expect(result.statusCode).toBe(400)
    expect(result.body).toContain('Unknown app')
    expect(location(result.headers)).toBeUndefined()
  })

  it('sends unsupported_response_type back to the app', async () => {
    const d = deps()
    const result = await authorize(query({ response_type: 'token' }), d.value)
    expect(result.statusCode).toBe(302)
    const loc = location(result.headers)
    expect(loc).toMatch(/^https:\/\/app\.example\.org\/cb\?error=unsupported_response_type&/)
    expect(loc).toMatch(/&state=s1&iss=https%3A%2F%2Fmcp\.example\.com$/)
    expect(d.putPending).not.toHaveBeenCalled()
  })

  it('appends with & when the redirect already has a query', async () => {
    const uri = 'https://app.example.org/cb?x=1'
    const d = deps({ client: { ...dcrClient, redirectUris: [uri] } })
    const result = await authorize(query({ redirect_uri: uri, response_type: 'token' }), d.value)
    expect(location(result.headers)).toMatch(
      /^https:\/\/app\.example\.org\/cb\?x=1&error=unsupported_response_type&/,
    )
  })

  it('sends invalid_target for a foreign resource', async () => {
    const d = deps()
    const result = await authorize(query({ resource: 'https://mcp.example.com/other' }), d.value)
    expect(location(result.headers)).toContain('error=invalid_target')
    expect(d.putPending).not.toHaveBeenCalled()
  })

  it.each([
    ['plain challenge method', { code_challenge_method: 'plain' }],
    ['short challenge', { code_challenge: 'abc' }],
    ['missing challenge', { code_challenge: undefined }],
    ['long state', { state: 'x'.repeat(1025) }],
  ])('sends invalid_request for %s', async (_label, overrides) => {
    const d = deps()
    const result = await authorize(query(overrides), d.value)
    expect(result.statusCode).toBe(302)
    expect(location(result.headers)).toContain('error=invalid_request')
    expect(d.putPending).not.toHaveBeenCalled()
  })

  it('sends invalid_scope for scopes other than links', async () => {
    const d = deps()
    const result = await authorize(query({ scope: 'links admin' }), d.value)
    expect(location(result.headers)).toContain('error=invalid_scope')
  })

  it('accepts the links scope', async () => {
    const d = deps()
    const result = await authorize(query({ scope: 'links' }), d.value)
    expect(location(result.headers)).toMatch(/^https:\/\/app\.example\.com\/connect\?request=/)
  })

  it('refuses with 429 when the cap is hit, before storing anything', async () => {
    const d = deps({ cap: { ok: false, message: 'Try again later.', resetAt: NOW + 1000 } })
    const result = await authorize(query(), d.value)
    expect(result.statusCode).toBe(429)
    expect(result.headers?.['content-type']).toContain('text/html')
    expect(d.capSite).toHaveBeenCalledWith('AUTHORIZE')
    expect(d.touchClient).not.toHaveBeenCalled()
    expect(d.putPending).not.toHaveBeenCalled()
    expect(location(result.headers)).toBeUndefined()
  })

  it.each([
    ['no client_id', query({ client_id: undefined })],
    ['an unknown client', query({ client_id: `dcr_${'z'.repeat(22)}` })],
    ['a wrong redirect', query({ redirect_uri: 'https://evil.example/cb' })],
    ['a bad response type', query({ response_type: 'token' })],
    ['no code challenge', query({ code_challenge: undefined })],
  ])('leaves the site cap untouched for %s', async (_name, q) => {
    const d = deps()
    d.getClient.mockImplementation((id: string) =>
      Promise.resolve(id === DCR_ID ? dcrClient : undefined),
    )
    await authorize(q, d.value)
    expect(d.capSite).not.toHaveBeenCalled()
    expect(d.putPending).not.toHaveBeenCalled()
  })

  it.each([
    ['cap check', (d: ReturnType<typeof deps>) => d.capSite.mockRejectedValue(new BusyError())],
    ['client read', (d: ReturnType<typeof deps>) => d.getClient.mockRejectedValue(new BusyError())],
    [
      'pending write',
      (d: ReturnType<typeof deps>) => d.putPending.mockRejectedValue(new BusyError()),
    ],
  ])('answers 503 busy when the %s is throttled', async (_name, arrange) => {
    const d = deps()
    arrange(d)
    const result = await authorize(query(), d.value)
    expect(result.statusCode).toBe(503)
    expect(result.body).toContain('Busy, try later.')
  })

  describe('with a real metadata fetcher', () => {
    const TOOL = 'https://tool.example.net/client.json'
    const TOOL_CB = 'https://tool.example.net/cb'
    const toolDoc = { clientId: TOOL, clientName: 'Tool', redirectUris: [TOOL_CB] }

    function fetching(cap: CapResult, cached: boolean) {
      const d = deps({ cap })
      const resolve = vi.fn(() =>
        Promise.resolve([{ address: '93.184.216.34', family: 4 as const }]),
      )
      const request = vi.fn(() =>
        Promise.resolve({
          status: 200,
          body: JSON.stringify({ client_id: TOOL, client_name: 'Tool', redirect_uris: [TOOL_CB] }),
        }),
      )
      const fetcher = createClientMetadataFetcher({
        store: {
          getClientDoc: () => Promise.resolve(cached ? toolDoc : undefined),
          putClientDoc: () => Promise.resolve(),
        },
        now: () => NOW,
        resolve,
        request,
      })
      return { d, resolve, request, value: { ...d.value, fetchClientDoc: fetcher } }
    }

    it('counts an uncached https client before anything is fetched', async () => {
      const f = fetching({ ok: false, message: 'Try again later.', resetAt: NOW + 1000 }, false)
      const result = await authorize(query({ client_id: TOOL, redirect_uri: TOOL_CB }), f.value)
      expect(result.statusCode).toBe(429)
      expect(f.d.capSite).toHaveBeenCalledTimes(1)
      expect(f.resolve).not.toHaveBeenCalled()
      expect(f.request).not.toHaveBeenCalled()
      expect(f.d.putPending).not.toHaveBeenCalled()
    })

    it('counts an uncached https client once', async () => {
      const f = fetching({ ok: true }, false)
      const result = await authorize(query({ client_id: TOOL, redirect_uri: TOOL_CB }), f.value)
      expect(result.statusCode).toBe(302)
      expect(f.d.capSite).toHaveBeenCalledTimes(1)
      expect(f.request).toHaveBeenCalledTimes(1)
    })

    it('counts a cached https client only for a valid request', async () => {
      const bad = fetching({ ok: true }, true)
      await authorize(
        query({ client_id: TOOL, redirect_uri: TOOL_CB, response_type: 'token' }),
        bad.value,
      )
      expect(bad.d.capSite).not.toHaveBeenCalled()
      const good = fetching({ ok: true }, true)
      const result = await authorize(query({ client_id: TOOL, redirect_uri: TOOL_CB }), good.value)
      expect(result.statusCode).toBe(302)
      expect(good.d.capSite).toHaveBeenCalledTimes(1)
      expect(good.request).not.toHaveBeenCalled()
    })
  })

  it('refuses an expired registration as an unknown app', async () => {
    const d = deps({ client: undefined })
    const result = await authorize(query(), d.value)
    expect(result.statusCode).toBe(400)
    expect(result.body).toContain('Unknown app')
    expect(d.getClient).toHaveBeenCalledWith(DCR_ID, NOW)
    expect(d.touchClient).not.toHaveBeenCalled()
    expect(d.putPending).not.toHaveBeenCalled()
    expect(location(result.headers)).toBeUndefined()
  })
})
