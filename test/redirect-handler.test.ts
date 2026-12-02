import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TtlCache } from '../functions/redirect/cache.js'
import {
  asLinkItem,
  createHandler,
  s3GetPage,
  type GetLink,
  type PageName,
} from '../functions/redirect/handler.js'
import type { LinkItem } from '../src/shared/link-item.js'

type ReadObject = (key: string) => Promise<string>

function event(method: string, rawPath: string): APIGatewayProxyEventV2 {
  return { rawPath, requestContext: { http: { method } } } as unknown as APIGatewayProxyEventV2
}

function link(overrides: Partial<LinkItem> = {}): LinkItem {
  return {
    pk: 'LINK#k7hq3mp',
    sk: 'LINK',
    code: 'k7hq3mp',
    status: 'active',
    createdAt: '2026-12-02T00:00:00.000Z',
    destination: 'https://example.com/target',
    ...overrides,
  }
}

const getPage = vi.fn((name: PageName) => Promise.resolve(`page:${name}`))

function setup(item: LinkItem | undefined, now: () => number = () => 0) {
  const getLink = vi.fn<GetLink>(() => Promise.resolve(item))
  const cache = new TtlCache<LinkItem | null>(60_000, 5000, now)
  return { getLink, handle: createHandler(getLink, getPage, cache) }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('redirect handler', () => {
  it('serves the home page at /', async () => {
    const { handle } = setup(undefined)
    const res = await handle(event('GET', '/'))
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('page:index.html')
    expect(res.headers?.['cache-control']).toBe('public, max-age=300, s-maxage=300')
    expect(res.headers?.['content-type']).toBe('text/html; charset=utf-8')
    expect(res.headers?.['x-content-type-options']).toBe('nosniff')
  })

  it('serves robots.txt', async () => {
    const { handle } = setup(undefined)
    const res = await handle(event('GET', '/robots.txt'))
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe(
      'User-agent: *\nAllow: /$\nAllow: /site/\nAllow: /terms$\nAllow: /privacy$\nDisallow: /\n',
    )
    expect(res.headers?.['content-type']).toBe('text/plain; charset=utf-8')
    expect(res.headers?.['cache-control']).toBe('public, max-age=3600, s-maxage=3600')
  })

  it.each([
    ['/terms', 'terms.html'],
    ['/privacy', 'privacy.html'],
  ] as const)('serves %s from the site without a link lookup', async (path, page) => {
    const { getLink, handle } = setup(undefined)
    for (const method of ['GET', 'HEAD']) {
      const res = await handle(event(method, path))
      expect(res.statusCode).toBe(200)
      expect(res.body).toBe(`page:${page}`)
      expect(res.headers?.['cache-control']).toBe('public, max-age=300, s-maxage=300')
      expect(res.headers?.['content-type']).toBe('text/html; charset=utf-8')
    }
    expect(getLink).not.toHaveBeenCalled()
  })

  it('treats /terms/ like any other non-code path', async () => {
    const { getLink, handle } = setup(undefined)
    const res = await handle(event('GET', '/terms/'))
    expect(res.statusCode).toBe(404)
    expect(res.body).toBe('page:404.html')
    expect(getLink).not.toHaveBeenCalled()
  })

  it('redirects an active link and follows the memory cache TTL', async () => {
    let time = 0
    const { getLink, handle } = setup(link(), () => time)
    const first = await handle(event('GET', '/K7HQ3MP'))
    expect(first.statusCode).toBe(302)
    expect(first.headers?.location).toBe('https://example.com/target')
    expect(first.headers?.['cache-control']).toBe('s-maxage=60, max-age=0, stale-if-error=0')
    expect(getLink).toHaveBeenCalledTimes(1)
    expect(getLink).toHaveBeenCalledWith('k7hq3mp')

    await handle(event('GET', '/K7HQ3MP'))
    expect(getLink).toHaveBeenCalledTimes(1)

    time = 45_000
    const later = await handle(event('GET', '/K7HQ3MP'))
    expect(later.statusCode).toBe(302)
    expect(later.headers?.['cache-control']).toBe('s-maxage=15, max-age=0, stale-if-error=0')
    expect(getLink).toHaveBeenCalledTimes(1)
  })

  it('returns 404 for an unknown code', async () => {
    const { handle } = setup(undefined)
    const res = await handle(event('GET', '/abc'))
    expect(res.statusCode).toBe(404)
    expect(res.body).toBe('page:404.html')
  })

  it('returns 404 for invalid paths without a lookup', async () => {
    const { getLink, handle } = setup(undefined)
    const invalid = await handle(event('GET', '/a.b'))
    expect(invalid.statusCode).toBe(404)
    expect(invalid.body).toBe('page:404.html')
    expect(invalid.headers?.['cache-control']).toBe('s-maxage=60, max-age=0, stale-if-error=0')
    expect(getLink).not.toHaveBeenCalled()
  })

  it('looks up /site as a code and returns 404 when unknown', async () => {
    const { getLink, handle } = setup(undefined)
    const site = await handle(event('GET', '/site'))
    expect(site.statusCode).toBe(404)
    expect(getLink).toHaveBeenCalledWith('site')
  })

  it('returns 410 disabled for a disabled link', async () => {
    const { handle } = setup(link({ status: 'disabled' }))
    const res = await handle(event('GET', '/abc'))
    expect(res.statusCode).toBe(410)
    expect(res.body).toBe('page:link-disabled.html')
  })

  it('returns 410 removed for a removed link', async () => {
    const { handle } = setup(link({ status: 'removed' }))
    const res = await handle(event('GET', '/abc'))
    expect(res.statusCode).toBe(410)
    expect(res.body).toBe('page:link-removed.html')
  })

  it('returns 410 removed for an active link without destination', async () => {
    const { handle } = setup(link({ destination: undefined }))
    const res = await handle(event('GET', '/abc'))
    expect(res.statusCode).toBe(410)
    expect(res.body).toBe('page:link-removed.html')
  })

  it('returns 410 removed for a non-http(s) or malformed destination', async () => {
    for (const destination of ['javascript:alert(1)', 'ftp://example.com/x', 'not a url']) {
      const { handle } = setup(link({ destination }))
      const res = await handle(event('GET', '/abc'))
      expect(res.statusCode).toBe(410)
      expect(res.body).toBe('page:link-removed.html')
      expect(res.headers?.location).toBeUndefined()
    }
  })

  it('rejects methods other than GET and HEAD', async () => {
    const { getLink, handle } = setup(link())
    const res = await handle(event('POST', '/abc'))
    expect(res.statusCode).toBe(405)
    expect(res.headers?.allow).toBe('GET, HEAD')
    expect(res.headers?.['cache-control']).toBe('no-store')
    expect(getLink).not.toHaveBeenCalled()
  })

  it('redirects HEAD requests for an active link', async () => {
    const { handle } = setup(link())
    const res = await handle(event('HEAD', '/abc'))
    expect(res.statusCode).toBe(302)
  })

  it('returns 503 on lookup failure and does not cache it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const getLink = vi.fn<GetLink>(() => Promise.reject(new Error('boom')))
    const handle = createHandler(
      getLink,
      getPage,
      new TtlCache<LinkItem | null>(60_000, 5000, () => 0),
    )
    const res = await handle(event('GET', '/abc'))
    expect(res.statusCode).toBe(503)
    expect(res.body).toBe('Temporarily unavailable')
    expect(res.headers?.['cache-control']).toBe('no-store')
    expect(console.error).toHaveBeenCalled()

    await handle(event('GET', '/abc'))
    expect(getLink).toHaveBeenCalledTimes(2)
  })
})

describe('asLinkItem', () => {
  it('treats items without a string code or status as not found', () => {
    expect(asLinkItem(undefined)).toBeUndefined()
    expect(asLinkItem({ code: 'abc' })).toBeUndefined()
    expect(asLinkItem({ code: 1, status: 'active' })).toBeUndefined()
    expect(asLinkItem({ code: 'abc', status: null })).toBeUndefined()
  })

  it('keeps a well-formed item', () => {
    const item = link()
    expect(asLinkItem({ ...item })).toEqual(item)
  })
})

describe('s3GetPage', () => {
  it('reads the page from site/ and caches it for 300 s', async () => {
    let time = 0
    const readObject = vi.fn<ReadObject>(() => Promise.resolve('<p>404</p>'))
    const pages = s3GetPage('bucket', readObject, () => time)
    expect(await pages('404.html')).toBe('<p>404</p>')
    expect(readObject).toHaveBeenCalledWith('site/404.html')
    time = 299_000
    expect(await pages('404.html')).toBe('<p>404</p>')
    expect(readObject).toHaveBeenCalledTimes(1)
  })

  it('falls back without caching when the read fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const readObject = vi.fn<ReadObject>(() => Promise.reject(new Error('nope')))
    const pages = s3GetPage('bucket', readObject, () => 0)
    expect(await pages('404.html')).toContain('Link not found')
    await pages('404.html')
    expect(readObject).toHaveBeenCalledTimes(2)
  })
})
