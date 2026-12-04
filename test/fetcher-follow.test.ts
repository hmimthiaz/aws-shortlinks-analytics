import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { FetcherInput } from '../src/check/fetcher-contract.js'
import {
  follow,
  liveRequest,
  pinnedLookup,
  type Answer,
  type FollowDeps,
  type HopRequest,
} from '../functions/fetcher/follow.js'

const PUBLIC: Answer[] = [{ address: '93.184.216.34', family: 4 }]

function input(url: string, overrides: Partial<FetcherInput> = {}): FetcherInput {
  return {
    url,
    domain: 'example.com',
    maxHops: 2,
    fetchTimeoutMs: 1000,
    budgetMs: 5000,
    ...overrides,
  }
}

type Reply = { status: number; location?: string } | Error

function fakeDeps(replies: Record<string, Reply>, answers: Record<string, Answer[]> = {}) {
  const requests: HopRequest[] = []
  const resolved: string[] = []
  const deps: FollowDeps = {
    resolve: (host) => {
      resolved.push(host)
      return Promise.resolve(answers[host] ?? PUBLIC)
    },
    request: (hop) => {
      requests.push(hop)
      const reply = replies[hop.url.href]
      if (reply === undefined) return Promise.reject(new Error(`no reply for ${hop.url.href}`))
      return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply)
    },
    now: () => 0,
  }
  return { deps, requests, resolved }
}

describe('follow', () => {
  it('reaches a 200 on the typed URL with the validated address and user agent', async () => {
    const { deps, requests } = fakeDeps({ 'https://a.test/': { status: 200 } })
    expect(await follow(input('https://a.test/'), deps)).toEqual({
      outcome: 'reached',
      addresses: ['https://a.test/'],
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      address: '93.184.216.34',
      family: 4,
      timeoutMs: 1000,
      userAgent: 'example.com-link-check/1.0 (+https://example.com/)',
    })
  })

  it('follows a relative redirect', async () => {
    const { deps } = fakeDeps({
      'https://a.test/': { status: 301, location: '/b?x=1' },
      'https://a.test/b?x=1': { status: 200 },
    })
    expect(await follow(input('https://a.test/'), deps)).toEqual({
      outcome: 'reached',
      addresses: ['https://a.test/', 'https://a.test/b?x=1'],
    })
  })

  it('treats any non-redirect status as reached', async () => {
    const { deps } = fakeDeps({
      'https://a.test/': { status: 302, location: 'https://c.test/' },
      'https://c.test/': { status: 404 },
    })
    expect(await follow(input('https://a.test/'), deps)).toEqual({
      outcome: 'reached',
      addresses: ['https://a.test/', 'https://c.test/'],
    })
  })

  it('refuses a third redirect when maxHops is 2', async () => {
    const { deps, requests } = fakeDeps({
      'https://a.test/': { status: 302, location: 'https://b.test/' },
      'https://b.test/': { status: 302, location: 'https://c.test/' },
      'https://c.test/': { status: 302, location: 'https://d.test/' },
    })
    expect(await follow(input('https://a.test/'), deps)).toEqual({
      outcome: 'refused',
      addresses: ['https://a.test/', 'https://b.test/', 'https://c.test/'],
      reason: 'too_many_redirects',
    })
    expect(requests).toHaveLength(3)
  })

  it('refuses any redirect when maxHops is 0', async () => {
    const { deps } = fakeDeps({ 'https://a.test/': { status: 302, location: 'https://b.test/' } })
    expect(await follow(input('https://a.test/', { maxHops: 0 }), deps)).toEqual({
      outcome: 'refused',
      addresses: ['https://a.test/'],
      reason: 'too_many_redirects',
    })
  })

  it.each([
    'ftp://x.test/',
    'https://user@x.test/',
    'https://app.example.com/',
    'http://x.test:8080/',
    'javascript:alert(1)',
  ])('refuses a hop to %s', async (location) => {
    const { deps, requests } = fakeDeps({ 'https://a.test/': { status: 302, location } })
    expect(await follow(input('https://a.test/'), deps)).toEqual({
      outcome: 'refused',
      addresses: ['https://a.test/'],
      reason: 'hop_not_allowed',
    })
    expect(requests).toHaveLength(1)
  })

  it('refuses a typed URL on a non-default port with no addresses', async () => {
    const { deps, requests, resolved } = fakeDeps({})
    expect(await follow(input('https://a.test:8443/'), deps)).toEqual({
      outcome: 'refused',
      addresses: [],
      reason: 'hop_not_allowed',
    })
    expect(requests).toHaveLength(0)
    expect(resolved).toHaveLength(0)
  })

  it('refuses when any answer is private, without a request', async () => {
    const { deps, requests } = fakeDeps(
      { 'https://a.test/': { status: 200 } },
      {
        'a.test': [
          { address: '93.184.216.34', family: 4 },
          { address: '127.0.0.1', family: 4 },
        ],
      },
    )
    expect(await follow(input('https://a.test/'), deps)).toEqual({
      outcome: 'refused',
      addresses: ['https://a.test/'],
      reason: 'private_address',
    })
    expect(requests).toHaveLength(0)
  })

  it.each(['http://10.0.0.1/', 'http://[::1]/'])(
    'refuses the private IP literal %s without resolving',
    async (url) => {
      const { deps, requests, resolved } = fakeDeps({ [url]: { status: 200 } })
      expect(await follow(input(url), deps)).toEqual({
        outcome: 'refused',
        addresses: [url],
        reason: 'private_address',
      })
      expect(resolved).toHaveLength(0)
      expect(requests).toHaveLength(0)
    },
  )

  it('prefers the IPv4 answer', async () => {
    const { deps, requests } = fakeDeps(
      { 'https://a.test/': { status: 200 } },
      {
        'a.test': [
          { address: '2606:4700::1', family: 6 },
          { address: '93.184.216.34', family: 4 },
        ],
      },
    )
    await follow(input('https://a.test/'), deps)
    expect(requests[0]).toMatchObject({ address: '93.184.216.34', family: 4 })
  })

  it('is unreachable when the resolver throws', async () => {
    const { deps, requests } = fakeDeps({ 'https://a.test/': { status: 200 } })
    deps.resolve = () => Promise.reject(Object.assign(new Error('nope'), { code: 'ENOTFOUND' }))
    expect(await follow(input('https://a.test/'), deps)).toEqual({
      outcome: 'unreachable',
      addresses: ['https://a.test/'],
    })
    expect(requests).toHaveLength(0)
  })

  it('is unreachable when the resolver returns no answers', async () => {
    const { deps, requests } = fakeDeps({ 'https://a.test/': { status: 200 } }, { 'a.test': [] })
    expect(await follow(input('https://a.test/'), deps)).toEqual({
      outcome: 'unreachable',
      addresses: ['https://a.test/'],
    })
    expect(requests).toHaveLength(0)
  })

  it('is unreachable with the addresses so far when a request aborts', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
    const { deps } = fakeDeps({
      'https://a.test/': { status: 302, location: 'https://b.test/' },
      'https://b.test/': abort,
    })
    expect(await follow(input('https://a.test/'), deps)).toEqual({
      outcome: 'unreachable',
      addresses: ['https://a.test/', 'https://b.test/'],
    })
  })

  it('is unreachable when the clock passes the budget before hop 2', async () => {
    const { deps, requests } = fakeDeps({
      'https://a.test/': { status: 302, location: 'https://b.test/' },
      'https://b.test/': { status: 200 },
    })
    let clock = 0
    deps.now = () => clock
    const request = deps.request
    deps.request = (hop) => {
      clock = 5000
      return request(hop)
    }
    expect(await follow(input('https://a.test/'), deps)).toEqual({
      outcome: 'unreachable',
      addresses: ['https://a.test/', 'https://b.test/'],
    })
    expect(requests.map((r) => r.url.href)).toEqual(['https://a.test/'])
  })

  it('caps the second hop timeout at the budget left', async () => {
    const { deps, requests } = fakeDeps({
      'https://a.test/': { status: 302, location: 'https://b.test/' },
      'https://b.test/': { status: 200 },
    })
    let clock = 0
    deps.now = () => clock
    const request = deps.request
    deps.request = (hop) => {
      clock = 4600
      return request(hop)
    }
    await follow(input('https://a.test/'), deps)
    expect(requests.map((r) => r.timeoutMs)).toEqual([1000, 400])
  })

  it('bounds DNS by the budget', async () => {
    const { deps, requests } = fakeDeps({ 'https://a.test/': { status: 200 } })
    deps.now = Date.now
    deps.resolve = () => new Promise<Answer[]>(() => {})
    const start = Date.now()
    expect(await follow(input('https://a.test/', { budgetMs: 50 }), deps)).toEqual({
      outcome: 'unreachable',
      addresses: ['https://a.test/'],
    })
    expect(Date.now() - start).toBeLessThan(1000)
    expect(requests).toHaveLength(0)
  })

  it('computes the request timeout after DNS returns', async () => {
    const { deps, requests } = fakeDeps({ 'https://a.test/': { status: 200 } })
    let clock = 0
    deps.now = () => clock
    deps.resolve = () => {
      clock = 4800
      return Promise.resolve(PUBLIC)
    }
    await follow(input('https://a.test/'), deps)
    expect(requests[0]?.timeoutMs).toBe(200)
  })

  it('is unreachable when DNS uses up the budget', async () => {
    const { deps, requests } = fakeDeps({ 'https://a.test/': { status: 200 } })
    let clock = 0
    deps.now = () => clock
    deps.resolve = () => {
      clock = 5000
      return Promise.resolve(PUBLIC)
    }
    expect(await follow(input('https://a.test/'), deps)).toEqual({
      outcome: 'unreachable',
      addresses: ['https://a.test/'],
    })
    expect(requests).toHaveLength(0)
  })
})

describe('liveRequest', () => {
  let server: http.Server | undefined

  afterEach(async () => {
    if (server) await new Promise((done) => server?.close(done))
    server = undefined
  })

  it('pins the connection to the given address and never reads the body', async () => {
    const seen: http.IncomingHttpHeaders[] = []
    const paths: string[] = []
    server = http.createServer((req, res) => {
      seen.push(req.headers)
      paths.push(req.url ?? '')
      res.writeHead(302, { location: '/next', 'content-type': 'text/plain' })
      res.on('error', () => {})
      res.end('x'.repeat(100_000))
    })
    await new Promise<void>((ready) => server?.listen(0, '127.0.0.1', ready))
    const { port } = server.address() as AddressInfo

    const result = await liveRequest({
      url: new URL(`http://unresolvable.test:${port}/a?b=1`),
      address: '127.0.0.1',
      family: 4,
      userAgent: 'example.com-link-check/1.0 (+https://example.com/)',
      timeoutMs: 2000,
    })

    expect(result).toEqual({ status: 302, location: '/next' })
    expect(paths).toEqual(['/a?b=1'])
    expect(seen[0]?.['user-agent']).toBe('example.com-link-check/1.0 (+https://example.com/)')
    expect(seen[0]?.cookie).toBeUndefined()
  })
})

describe('pinnedLookup', () => {
  it('answers every lookup with the pinned address', () => {
    const lookup = pinnedLookup('93.184.216.34', 4)
    const calls: unknown[][] = []
    lookup('ignored.example', { all: true }, (...args: unknown[]) => calls.push(args))
    lookup('ignored.example', {}, (...args: unknown[]) => calls.push(args))
    expect(calls).toEqual([
      [null, [{ address: '93.184.216.34', family: 4 }]],
      [null, '93.184.216.34', 4],
    ])
  })
})
