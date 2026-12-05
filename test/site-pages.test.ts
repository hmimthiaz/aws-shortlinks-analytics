import { describe, expect, it } from 'vitest'
import {
  canonicalPath,
  invalidationPaths,
  markdownPath,
  robotsTxt,
  routeForPath,
  sitemapXml,
  sitePages,
  siteRoutes,
  skillName,
} from '../src/shared/site-pages.js'

describe('canonical paths', () => {
  it('maps page files to their paths, /mcp included whatever the published state', () => {
    expect(canonicalPath('privacy.html')).toBe('/privacy')
    expect(canonicalPath('mcp.html')).toBe('/mcp')
    expect(canonicalPath('404.html')).toBeUndefined()
  })
})

describe('site route manifest', () => {
  const published = { domain: 'example.com', mcpPublished: true }
  const unpublished = { domain: 'example.com', mcpPublished: false }

  it('lists the pages in order, adding /mcp last only when published', () => {
    expect(sitePages({ mcpPublished: false }).map((p) => p.path)).toEqual([
      '/',
      '/about',
      '/contact',
      '/terms',
      '/privacy',
    ])
    expect(sitePages({ mcpPublished: true }).map((p) => p.path)).toEqual([
      '/',
      '/about',
      '/contact',
      '/terms',
      '/privacy',
      '/mcp',
    ])
  })

  it('maps a page path to its Markdown path', () => {
    expect(markdownPath('/')).toBe('/index.md')
    expect(markdownPath('/about')).toBe('/about.md')
  })

  it('names the skill from the domain', () => {
    expect(skillName('example.com')).toBe('example-com-links')
  })

  it('publishes no discovery route while unpublished', () => {
    const routes = siteRoutes(unpublished)
    expect(routes).toHaveLength(10)
    expect(routes.some((r) => r.path.startsWith('/.well-known/'))).toBe(false)
    expect(routes.some((r) => r.path.startsWith('/mcp'))).toBe(false)
  })

  it('lists pages, Markdown and discovery routes when published', () => {
    const routes = siteRoutes(published)
    expect(routes).toHaveLength(16)
    expect(routes.filter((r) => r.kind === 'page')).toHaveLength(6)
    expect(routes.filter((r) => r.kind === 'markdown')).toHaveLength(6)
    expect(routes.filter((r) => r.kind === 'discovery')).toEqual([
      {
        path: '/.well-known/api-catalog',
        key: 'well-known/api-catalog.json',
        contentType: 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
        kind: 'discovery',
      },
      {
        path: '/.well-known/mcp/server-card.json',
        key: 'well-known/mcp-server-card.json',
        contentType: 'application/json; charset=utf-8',
        kind: 'discovery',
      },
      {
        path: '/.well-known/agent-skills/index.json',
        key: 'well-known/agent-skills/index.json',
        contentType: 'application/json; charset=utf-8',
        kind: 'discovery',
      },
      {
        path: '/.well-known/agent-skills/example-com-links/SKILL.md',
        key: 'well-known/agent-skills/example-com-links/SKILL.md',
        contentType: 'text/markdown; charset=utf-8',
        kind: 'discovery',
      },
    ])
  })

  it('keeps every path unique and gives every page a Markdown sibling', () => {
    for (const o of [published, unpublished]) {
      const routes = siteRoutes(o)
      expect(new Set(routes.map((r) => r.path)).size).toBe(routes.length)
      for (const page of routes.filter((r) => r.kind === 'page')) {
        const md = routes.find((r) => r.kind === 'markdown' && r.file === page.file)
        expect(md?.path, page.path).toBe(page.path === '/' ? '/index.md' : `${page.path}.md`)
        expect(md?.key, page.path).toBe(page.key.replace(/\.html$/, '.md'))
        expect(md?.contentType).toBe('text/markdown; charset=utf-8')
      }
    }
  })

  it('builds the robots body from the manifest', () => {
    expect(robotsTxt({ ...unpublished, allowAiTraining: false })).toBe(
      [
        'User-agent: *',
        'Content-Signal: search=yes, ai-input=yes, ai-train=no',
        'Allow: /$',
        'Allow: /about$',
        'Allow: /contact$',
        'Allow: /terms$',
        'Allow: /privacy$',
        'Allow: /index.md$',
        'Allow: /about.md$',
        'Allow: /contact.md$',
        'Allow: /terms.md$',
        'Allow: /privacy.md$',
        'Allow: /sitemap.xml$',
        'Allow: /favicon.ico$',
        'Allow: /site/',
        'Disallow: /site/*.html',
        'Disallow: /site/*.md',
        'Disallow: /',
        '',
        'Sitemap: https://example.com/sitemap.xml',
        '',
      ].join('\n'),
    )
  })

  it('signals AI training when allowed', () => {
    expect(robotsTxt({ ...unpublished, allowAiTraining: true })).toContain(
      'Content-Signal: search=yes, ai-input=yes, ai-train=yes',
    )
  })

  it('allows the MCP page and discovery files in robots only when published', () => {
    const robots = robotsTxt({ ...published, allowAiTraining: false })
    expect(robots).toContain('Allow: /mcp$')
    expect(robots).toContain('Allow: /mcp.md$')
    expect(robots).toContain('Allow: /.well-known/api-catalog$')
  })

  it('lists pages only in the sitemap', () => {
    expect(sitemapXml(unpublished).match(/<loc>/g)).toHaveLength(5)
    const xml = sitemapXml(published, { '/mcp': '2026-12-05' })
    expect(xml.match(/<loc>/g)).toHaveLength(6)
    expect(xml).toContain(
      '<url><loc>https://example.com/mcp</loc><lastmod>2026-12-05</lastmod></url>',
    )
    expect(xml).not.toContain('.md')
    expect(xml).not.toContain('.well-known')
  })

  it('finds routes by exact path', () => {
    expect(routeForPath('/about.md', unpublished)?.key).toBe('about.md')
    expect(routeForPath('/mcp', unpublished)).toBeUndefined()
    expect(routeForPath('/mcp', published)?.file).toBe('mcp.html')
  })

  it('invalidates the full manifest whatever the published state', () => {
    const paths = invalidationPaths({ domain: 'example.com' })
    expect(paths).toContain('/mcp')
    expect(paths).toContain('/mcp.md')
    const full = siteRoutes(published)
    for (const route of full.filter((r) => r.kind === 'discovery')) {
      expect(paths).toContain(route.path)
    }
    expect(new Set(paths)).toEqual(
      new Set([
        ...full.map((r) => r.path),
        '/site/*',
        '/sitemap.xml',
        '/robots.txt',
        '/favicon.ico',
      ]),
    )
    expect(paths).toHaveLength(full.length + 4)
  })
})
