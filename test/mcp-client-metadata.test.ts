import { describe, expect, it, vi } from 'vitest'
import {
  createClientMetadataFetcher,
  liveMetadataDeps,
  type ClientDocResult,
  type MetadataDeps,
} from '../functions/mcp/client-metadata.js'
import type { ClientDoc } from '../functions/mcp/mcp-store.js'
import { hashSecret } from '../src/shared/mcp-oauth.js'

const URL_ID = 'https://app.example.com/oauth/client.json'
const PUBLIC = [{ address: '93.184.216.34', family: 4 as const }]

const validDoc = (overrides: Record<string, unknown> = {}) => ({
  client_id: URL_ID,
  client_name: '  Example\u0007  App ',
  redirect_uris: ['https://app.example.com/callback'],
  token_endpoint_auth_method: 'none',
  logo_uri: 'https://app.example.com/logo.png',
  ...overrides,
})

function harness(
  response: Awaited<ReturnType<MetadataDeps['request']>> | Error = {
    status: 200,
    body: JSON.stringify(validDoc()),
  },
) {
  const cache = new Map<string, ClientDoc>()
  const puts: Array<{ hash: string; doc: ClientDoc; now: number }> = []
  const resolved: string[] = []
  const requested: Array<{ url: string; address: string; family: 4 | 6 }> = []
  let answers = PUBLIC as Array<{ address: string; family: 4 | 6 }>
  const deps: MetadataDeps = {
    store: {
      getClientDoc: (hash) => Promise.resolve(cache.get(hash)),
      putClientDoc: (hash, doc, now) => {
        puts.push({ hash, doc, now })
        cache.set(hash, doc)
        return Promise.resolve()
      },
    },
    now: () => 1_000,
    resolve: (host) => {
      resolved.push(host)
      return Promise.resolve(answers)
    },
    request: (url, address, family) => {
      requested.push({ url: url.href, address, family })
      return response instanceof Error ? Promise.reject(response) : Promise.resolve(response)
    },
  }
  const fetcher = createClientMetadataFetcher(deps)
  const gates: string[] = []
  return {
    fetchDoc: (clientId: string, allow = true) =>
      fetcher(clientId, () => {
        gates.push(clientId)
        return Promise.resolve(allow)
      }),
    gates,
    puts,
    resolved,
    requested,
    setAnswers: (next: typeof answers) => {
      answers = next
    },
  }
}

describe('createClientMetadataFetcher', () => {
  it('asks before an outbound fetch and stops when refused', async () => {
    const h = harness()
    expect(await h.fetchDoc(URL_ID, false)).toEqual({ ok: false, reason: 'refused' })
    expect(h.gates).toEqual([URL_ID])
    expect(h.resolved).toEqual([])
    expect(h.requested).toEqual([])
  })

  it('serves a cached document without asking', async () => {
    const h = harness()
    await h.fetchDoc(URL_ID)
    await h.fetchDoc(URL_ID)
    expect(h.gates).toEqual([URL_ID])
  })

  it('fetches, validates and caches a valid document', async () => {
    const h = harness()
    const first: ClientDocResult = await h.fetchDoc(URL_ID)
    expect(first).toEqual({
      ok: true,
      doc: {
        clientId: URL_ID,
        clientName: 'Example App',
        redirectUris: ['https://app.example.com/callback'],
      },
    })
    expect(h.puts).toHaveLength(1)
    expect(h.puts[0]?.hash).toBe(hashSecret(URL_ID))
    expect(h.puts[0]?.now).toBe(1_000)
    expect(h.resolved).toEqual(['app.example.com'])
    expect(h.requested).toEqual([{ url: URL_ID, address: '93.184.216.34', family: 4 }])

    const second = await h.fetchDoc(URL_ID)
    expect(second).toEqual(first)
    expect(h.resolved).toHaveLength(1)
    expect(h.puts).toHaveLength(1)
  })

  it("accepts Codex's document, whose loopback addresses carry no port", async () => {
    const codexId = 'https://chatgpt.com/oauth/codex/client.json'
    const codex = {
      client_id: codexId,
      client_uri: 'https://chatgpt.com/codex',
      application_type: 'native',
      redirect_uris: ['http://127.0.0.1/callback', 'http://localhost/callback'],
      token_endpoint_auth_method: 'none',
      token_endpoint_auth_methods_supported: ['none'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      client_name: 'Codex',
      logo_uri: 'https://persistent.oaistatic.com/sonic/misc/openai-logo.png',
    }
    const h = harness({ status: 200, body: JSON.stringify(codex) })
    expect(await h.fetchDoc(codexId)).toEqual({
      ok: true,
      doc: {
        clientId: codexId,
        clientName: 'Codex',
        redirectUris: ['http://127.0.0.1/callback', 'http://localhost/callback'],
      },
    })
  })

  it('gives up within 2 s when the DNS lookup never answers', async () => {
    vi.useFakeTimers()
    try {
      const request = vi.fn()
      const fetcher = createClientMetadataFetcher({
        store: { getClientDoc: () => Promise.resolve(undefined), putClientDoc: vi.fn() },
        now: () => 1_000,
        resolve: () => new Promise(() => {}),
        request,
      })
      const result = fetcher(URL_ID, () => Promise.resolve(true))
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await result).toEqual({ ok: false, reason: 'unreachable' })
      expect(request).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    'http://app.example.com/oauth/client.json',
    'https://app.example.com:8443/x.json',
    'https://app.example.com/',
    'https://app.example.com',
    'https://user:pw@app.example.com/x.json',
    'https://app.example.com/x.json#frag',
    `https://app.example.com/${'a'.repeat(513 - 24)}`,
    'not a url',
    `https://app.example.com/${'€'.repeat(400)}`,
    'https://аpp.example.com/x.json',
  ])('refuses %s as bad_url without resolving', async (clientId) => {
    const h = harness()
    expect(await h.fetchDoc(clientId)).toEqual({ ok: false, reason: 'bad_url' })
    expect(h.resolved).toHaveLength(0)
    expect(h.puts).toHaveLength(0)
  })

  it('accepts an explicit 443 port', async () => {
    const h = harness({
      status: 200,
      body: JSON.stringify(validDoc({ client_id: 'https://app.example.com:443/c.json' })),
    })
    const result = await h.fetchDoc('https://app.example.com:443/c.json')
    expect(result.ok).toBe(true)
  })

  it('refuses when any answer is not public, without a request', async () => {
    const h = harness()
    h.setAnswers([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ])
    expect(await h.fetchDoc(URL_ID)).toEqual({ ok: false, reason: 'not_public' })
    expect(h.requested).toHaveLength(0)
    expect(h.puts).toHaveLength(0)
  })

  it('treats no DNS answers as unreachable', async () => {
    const h = harness()
    h.setAnswers([])
    expect(await h.fetchDoc(URL_ID)).toEqual({ ok: false, reason: 'unreachable' })
    expect(h.requested).toHaveLength(0)
  })

  it.each([
    [{ status: 302, body: '' }, 'bad_status'],
    [{ status: 404, body: '{}' }, 'bad_status'],
    ['too_large', 'too_large'],
    [new Error('connect ECONNREFUSED'), 'unreachable'],
  ] as const)('maps the response %o to %s', async (response, reason) => {
    const h = harness(response)
    expect(await h.fetchDoc(URL_ID)).toEqual({ ok: false, reason })
    expect(h.puts).toHaveLength(0)
  })

  it.each([
    ['not json', 'not json'],
    ['another client_id', JSON.stringify(validDoc({ client_id: 'https://evil.example/x.json' }))],
    ['an http redirect', JSON.stringify(validDoc({ redirect_uris: ['http://example.com/cb'] }))],
    ['no redirects', JSON.stringify(validDoc({ redirect_uris: [] }))],
    [
      'eleven redirects',
      JSON.stringify(validDoc({ redirect_uris: Array(11).fill('https://a.example/cb') })),
    ],
    ['an empty name', JSON.stringify(validDoc({ client_name: '' }))],
    ['a long name', JSON.stringify(validDoc({ client_name: 'x'.repeat(201) }))],
    ['no name', JSON.stringify(validDoc({ client_name: undefined }))],
    [
      'a secret auth method',
      JSON.stringify(validDoc({ token_endpoint_auth_method: 'client_secret_basic' })),
    ],
    ['an array', '[]'],
  ])('refuses a document with %s as bad_document', async (_label, body) => {
    const h = harness({ status: 200, body })
    expect(await h.fetchDoc(URL_ID)).toEqual({ ok: false, reason: 'bad_document' })
    expect(h.puts).toHaveLength(0)
  })
})

describe('liveMetadataDeps', () => {
  it('keeps the store, resolves IP literals locally and fails when nothing listens', async () => {
    const store: MetadataDeps['store'] = {
      getClientDoc: () => Promise.resolve(undefined),
      putClientDoc: () => Promise.resolve(),
    }
    const deps = liveMetadataDeps(store)
    expect(deps.store).toBe(store)
    expect(typeof deps.now()).toBe('number')
    expect(await deps.resolve('127.0.0.1')).toEqual([{ address: '127.0.0.1', family: 4 }])
    await expect(
      deps.request(
        new URL('https://127.0.0.1:1/x.json'),
        '127.0.0.1',
        4,
        AbortSignal.timeout(2_000),
      ),
    ).rejects.toThrow()
  })
})
