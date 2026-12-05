import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TtlCache } from '../functions/redirect/cache.js'
import {
  asLinkItem,
  createHandler,
  ownerState,
  s3GetPage,
  type GetLink,
  type GetOwner,
} from '../functions/redirect/handler.js'
import type { LinkItem } from '../src/shared/link-item.js'
import { invalidationPaths, robotsTxt, siteRoutes } from '../src/shared/site-pages.js'
import type { OwnerState } from '../src/shared/link-state.js'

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

const getPage = vi.fn((name: string) => Promise.resolve(`page:${name}`))

function setup(
  item: LinkItem | undefined,
  now: () => number = () => 0,
  owner: OwnerState = 'unknown',
  mcpPublished = false,
) {
  const getLink = vi.fn<GetLink>(() => Promise.resolve(item))
  const getOwner = vi.fn<GetOwner>(() => Promise.resolve(owner))
  const linkCache = new TtlCache<LinkItem | null>(60_000, 5000, now)
  const ownerCache = new TtlCache<OwnerState>(60_000, 5000, now)
  return {
    getLink,
    getOwner,
    ownerCache,
    handle: createHandler({
      routes: { domain: 'example.com', mcpPublished },
      allowAiTraining: false,
      getLink,
      getOwner,
      getPage,
      linkCache,
      ownerCache,
    }),
  }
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
      robotsTxt({ domain: 'example.com', mcpPublished: false, allowAiTraining: false }),
    )
    expect(res.body?.split('\n')[1]).toBe('Content-Signal: search=yes, ai-input=yes, ai-train=no')
    expect(res.body).not.toContain('/mcp')
    expect(res.headers?.['content-type']).toBe('text/plain; charset=utf-8')
    expect(res.headers?.['cache-control']).toBe('public, max-age=3600, s-maxage=3600')
  })

  it('treats /mcp as a link code while MCP is unpublished', async () => {
    const { handle, getLink } = setup(undefined)
    const res = await handle(event('GET', '/mcp'))
    expect(getLink).toHaveBeenCalledWith('mcp')
    expect(res.statusCode).toBe(404)
    expect(res.body).toBe('page:404.html')
  })

  it('serves the MCP page and lists it once published', async () => {
    const { handle, getLink } = setup(undefined, () => 0, 'unknown', true)
    const res = await handle(event('GET', '/mcp'))
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('page:mcp.html')
    expect(getLink).not.toHaveBeenCalled()
    const sitemap = await handle(event('GET', '/sitemap.xml'))
    expect(sitemap.body).toContain('<loc>https://example.com/mcp</loc>')
  })

  it('serves a sitemap of the public pages only', async () => {
    const { handle, getLink } = setup(undefined)
    const res = await handle(event('GET', '/sitemap.xml'))
    expect(res.statusCode).toBe(200)
    expect(res.headers?.['content-type']).toBe('application/xml; charset=utf-8')
    expect(res.headers?.['cache-control']).toBe('public, max-age=3600, s-maxage=3600')
    expect(res.body?.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true)
    expect([...(res.body ?? '').matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1])).toEqual([
      'https://example.com/',
      'https://example.com/about',
      'https://example.com/contact',
      'https://example.com/terms',
      'https://example.com/privacy',
    ])
    expect(getLink).not.toHaveBeenCalled()
  })

  it('redirects /favicon.ico to the brand asset for GET and HEAD', async () => {
    const { getLink, handle } = setup(undefined)
    for (const method of ['GET', 'HEAD']) {
      const res = await handle(event(method, '/favicon.ico'))
      expect(res.statusCode).toBe(301)
      expect(res.headers?.location).toBe('/site/assets/brand/favicon.ico')
      expect(res.headers?.['cache-control']).toBe('public, max-age=86400')
    }
    expect(getLink).not.toHaveBeenCalled()
  })

  it.each([
    ['/about', 'about.html'],
    ['/contact', 'contact.html'],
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
    const { handle } = setup(link({ status: 'disabled', ownerDisabled: true }))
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
    const handle = createHandler({
      routes: { domain: 'example.com', mcpPublished: false },
      allowAiTraining: false,
      getLink,
      getOwner: vi.fn<GetOwner>(() => Promise.resolve('unknown')),
      getPage,
      linkCache: new TtlCache<LinkItem | null>(60_000, 5000, () => 0),
      ownerCache: new TtlCache<OwnerState>(60_000, 5000, () => 0),
    })
    const res = await handle(event('GET', '/abc'))
    expect(res.statusCode).toBe(503)
    expect(res.body).toBe('Temporarily unavailable')
    expect(res.headers?.['cache-control']).toBe('no-store')
    expect(console.error).toHaveBeenCalled()

    await handle(event('GET', '/abc'))
    expect(getLink).toHaveBeenCalledTimes(2)
  })

  it.each(['blocked', 'deleted'] as const)(
    'returns 410 removed when the owner is %s',
    async (owner) => {
      const { getOwner, handle } = setup(link({ ownerId: 'g1' }), () => 0, owner)
      const res = await handle(event('GET', '/abc'))
      expect(res.statusCode).toBe(410)
      expect(res.body).toBe('page:link-removed.html')
      expect(res.headers?.location).toBeUndefined()
      expect(getOwner).toHaveBeenCalledTimes(1)
      expect(getOwner).toHaveBeenCalledWith('g1')
    },
  )

  it('redirects when the owner is active', async () => {
    const { getOwner, handle } = setup(link({ ownerId: 'g1' }), () => 0, 'active')
    const res = await handle(event('GET', '/abc'))
    expect(res.statusCode).toBe(302)
    expect(res.headers?.location).toBe('https://example.com/target')
    expect(res.headers?.['cache-control']).toBe('s-maxage=60, max-age=0, stale-if-error=0')
    expect(getOwner).toHaveBeenCalledTimes(1)
    expect(getOwner).toHaveBeenCalledWith('g1')
  })

  it('returns 410 disabled for an owner-disabled link', async () => {
    const { handle } = setup(link({ ownerDisabled: true, status: 'disabled' }))
    const res = await handle(event('GET', '/abc'))
    expect(res.statusCode).toBe(410)
    expect(res.body).toBe('page:link-disabled.html')
  })

  it.each([
    ['adminDisabled', { adminDisabled: true }],
    [
      'safetyDisabled',
      {
        safetyDisabled: {
          source: 'blocklist',
          entryId: 'e1',
          at: '2026-12-03T00:00:00.000Z',
          notice: 'Blocked',
        },
      },
    ],
    ['deletedAt', { deletedAt: '2026-12-03T00:00:00.000Z' }],
    ['purging', { purging: true }],
  ] as const)('returns 410 removed for a link with %s', async (_name, flags) => {
    const { handle } = setup(link({ status: 'disabled', ...flags }))
    const res = await handle(event('GET', '/abc'))
    expect(res.statusCode).toBe(410)
    expect(res.body).toBe('page:link-removed.html')
  })

  it('skips the owner lookup without an ownerId or for a removed link', async () => {
    for (const item of [link(), link({ status: 'removed', ownerId: 'g1' })]) {
      const { getOwner, handle } = setup(item, () => 0, 'blocked')
      await handle(event('GET', '/abc'))
      expect(getOwner).not.toHaveBeenCalled()
    }
  })

  it('uses the smaller of the link and owner cache TTLs', async () => {
    let time = 0
    const { getOwner, ownerCache, handle } = setup(link({ ownerId: 'g1' }), () => time, 'active')
    ownerCache.set('g1', 'active')
    time = 30_000
    const res = await handle(event('GET', '/abc'))
    expect(res.statusCode).toBe(302)
    expect(getOwner).not.toHaveBeenCalled()
    expect(res.headers?.['cache-control']).toBe('s-maxage=30, max-age=0, stale-if-error=0')
  })

  it('returns 503 when the owner lookup fails and caches only the link', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { getLink, getOwner, handle } = setup(link({ ownerId: 'g1' }))
    getOwner.mockImplementation(() => Promise.reject(new Error('boom')))
    const res = await handle(event('GET', '/abc'))
    expect(res.statusCode).toBe(503)
    expect(res.body).toBe('Temporarily unavailable')
    expect(res.headers?.['cache-control']).toBe('no-store')
    expect(console.error).toHaveBeenCalledWith('Owner lookup failed', {
      code: 'abc',
      error: 'Error',
    })

    await handle(event('GET', '/abc'))
    expect(getLink).toHaveBeenCalledTimes(1)
    expect(getOwner).toHaveBeenCalledTimes(2)
  })
})

describe('ownerState', () => {
  it('maps member items to owner states', () => {
    expect(ownerState(undefined)).toBe('unknown')
    expect(ownerState({ status: 'blocked' })).toBe('blocked')
    expect(ownerState({ status: 'x' })).toBe('unknown')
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

  it('returns nothing and caches nothing when the read fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const readObject = vi.fn<ReadObject>(() => Promise.reject(new Error('nope')))
    const pages = s3GetPage('bucket', readObject, () => 0)
    expect(await pages('404.html')).toBeUndefined()
    await pages('404.html')
    expect(readObject).toHaveBeenCalledTimes(2)
  })
})

describe('page read failures on non-HTML routes', () => {
  function failing(path: string) {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const readObject = vi.fn<ReadObject>(() => Promise.reject(new Error('nope')))
    const handle = createHandler({
      routes: { domain: 'example.com', mcpPublished: true },
      allowAiTraining: false,
      getLink: vi.fn<GetLink>(() => Promise.resolve(undefined)),
      getOwner: vi.fn<GetOwner>(() => Promise.resolve('unknown')),
      getPage: s3GetPage('bucket', readObject, () => 0),
    })
    return handle(event('GET', path))
  }

  it.each(['/about.md', '/.well-known/api-catalog'])(
    'answers 503 no-store for %s',
    async (path) => {
      const res = await failing(path)
      expect(res.statusCode).toBe(503)
      expect(res.headers?.['cache-control']).toBe('no-store')
    },
  )

  it('keeps the HTML fallback for an HTML page, without caching it', async () => {
    const res = await failing('/about')
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('Page not available')
    expect(res.headers?.['cache-control']).toBe('no-store')
  })

  it('sends a link error page fallback without caching it', async () => {
    const res = await failing('/K7HQ3MP')
    expect(res.statusCode).toBe(404)
    expect(res.body).toContain('Link not found')
    expect(res.headers?.['cache-control']).toBe('no-store')
  })
})

describe('markdown and discovery routes', () => {
  it('serves a Markdown copy without a link lookup', async () => {
    const { handle, getLink } = setup(undefined, () => 0, 'unknown', true)
    const res = await handle(event('GET', '/about.md'))
    expect(res.statusCode).toBe(200)
    expect(res.headers?.['content-type']).toBe('text/markdown; charset=utf-8')
    expect(res.headers?.vary).toBe('Accept')
    expect(res.headers?.link).toBe('</about>; rel="canonical"')
    expect(res.body).toBe('page:about.md')
    expect(getLink).not.toHaveBeenCalled()
  })

  it('sends Link headers on pages', async () => {
    const { handle } = setup(undefined, () => 0, 'unknown', true)
    const res = await handle(event('GET', '/'))
    expect(res.headers?.vary).toBe('Accept')
    expect(res.headers?.link).toBe(
      '</sitemap.xml>; rel="sitemap", </index.md>; rel="alternate"; type="text/markdown", </.well-known/api-catalog>; rel="api-catalog", </mcp>; rel="service-doc"',
    )
  })

  it('serves discovery files with CORS', async () => {
    const { handle } = setup(undefined, () => 0, 'unknown', true)
    const res = await handle(event('GET', '/.well-known/api-catalog'))
    expect(res.headers?.['content-type']).toBe(
      'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
    )
    expect(res.headers?.['access-control-allow-origin']).toBe('*')
    expect(res.headers?.['cache-control']).toBe('public, max-age=3600, s-maxage=3600')
    expect(res.body).toBe('page:well-known/api-catalog.json')
  })

  it('serves the same headers for HEAD', async () => {
    const { handle } = setup(undefined, () => 0, 'unknown', true)
    const res = await handle(event('HEAD', '/about.md'))
    expect(res.headers?.['content-type']).toBe('text/markdown; charset=utf-8')
  })

  it('omits MCP links and serves no MCP route when unpublished', async () => {
    const { handle, getLink } = setup(undefined)
    const home = await handle(event('GET', '/'))
    expect(home.headers?.link).not.toContain('api-catalog')
    for (const path of [
      '/.well-known/api-catalog',
      '/mcp.md',
      '/.well-known/mcp/server-card.json',
    ]) {
      const res = await handle(event('GET', path))
      expect(res.statusCode).toBe(404)
      expect(res.body).toBe('page:404.html')
    }
    expect(getLink).not.toHaveBeenCalled()
  })

  it('answers HTML and Markdown with their own types in either order', async () => {
    const html = { type: 'text/html; charset=utf-8', path: '/about' }
    const markdown = { type: 'text/markdown; charset=utf-8', path: '/about.md' }
    for (const order of [
      [html, markdown],
      [markdown, html],
    ]) {
      const { handle } = setup(undefined, () => 0, 'unknown', true)
      for (const { type, path } of order) {
        const res = await handle(event('GET', path))
        expect(res.headers?.['content-type']).toBe(type)
        expect(res.headers?.vary).toBe('Accept')
      }
    }
  })

  it('allows the Markdown copies in the served robots rules', async () => {
    const published = await setup(undefined, () => 0, 'unknown', true).handle(
      event('GET', '/robots.txt'),
    )
    expect(published.body).toContain('Allow: /about.md$')
    expect(published.body).toContain('Allow: /mcp$')
    expect(published.body).toContain('Allow: /mcp.md$')
    expect(published.body).toContain('Disallow: /site/*.md')
    const unpublished = await setup(undefined).handle(event('GET', '/robots.txt'))
    expect(unpublished.body).toContain('Allow: /about.md$')
    expect(unpublished.body).not.toContain('/mcp')
    expect(unpublished.body).toContain('Disallow: /site/*.md')
  })

  it('invalidates the page and Markdown paths whatever the published state', () => {
    expect(invalidationPaths({ domain: 'example.com' })).toEqual(
      expect.arrayContaining(['/about', '/about.md', '/mcp', '/mcp.md']),
    )
  })

  it('invalidates every route served when published', () => {
    const paths = invalidationPaths({ domain: 'example.com' })
    for (const route of siteRoutes({ domain: 'example.com', mcpPublished: true })) {
      expect(paths).toContain(route.path)
    }
  })

  it('keeps 32 distinct keys cached', async () => {
    const readObject = vi.fn<ReadObject>((key) => Promise.resolve(key))
    const pages = s3GetPage('bucket', readObject, () => 0)
    const keys = Array.from({ length: 32 }, (_, i) => `k${i}.md`)
    for (const key of keys) await pages(key)
    for (const key of keys) await pages(key)
    expect(readObject).toHaveBeenCalledTimes(32)
  })
})
