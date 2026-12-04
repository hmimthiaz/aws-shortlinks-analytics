import { describe, expect, it } from 'vitest'
import {
  canonicalPath,
  invalidationPaths,
  pageForPath,
  robotsTxt,
  SITE_PAGES,
  type SitePage,
  sitemapXml,
} from '../src/shared/site-pages.js'

describe('site pages', () => {
  it('lists the five pages in order', () => {
    const pages: readonly SitePage[] = SITE_PAGES
    expect(pages.map((p) => p.path)).toEqual(['/', '/about', '/contact', '/terms', '/privacy'])
  })

  it('builds the robots body', () => {
    expect(robotsTxt('example.com')).toBe(
      [
        'User-agent: *',
        'Allow: /$',
        'Allow: /about$',
        'Allow: /contact$',
        'Allow: /terms$',
        'Allow: /privacy$',
        'Allow: /sitemap.xml$',
        'Allow: /favicon.ico$',
        'Allow: /site/',
        'Disallow: /site/*.html',
        'Disallow: /',
        '',
        'Sitemap: https://example.com/sitemap.xml',
        '',
      ].join('\n'),
    )
  })

  it('lists five pages without lastmod by default', () => {
    const xml = sitemapXml('example.com')
    expect(xml.match(/<loc>/g)).toHaveLength(5)
    expect(xml).not.toContain('<lastmod>')
  })

  it('adds lastmod only for the paths in the map', () => {
    const xml = sitemapXml('example.com', { '/about': '2026-12-04' })
    expect(xml.match(/<lastmod>/g)).toHaveLength(1)
    expect(xml).toContain(
      '<url><loc>https://example.com/about</loc><lastmod>2026-12-04</lastmod></url>',
    )
  })

  it('lists the paths to invalidate', () => {
    expect(invalidationPaths()).toEqual([
      '/site/*',
      '/',
      '/about',
      '/contact',
      '/terms',
      '/privacy',
      '/sitemap.xml',
      '/robots.txt',
      '/favicon.ico',
    ])
  })

  it('maps paths and files exactly', () => {
    expect(pageForPath('/about')).toBe('about.html')
    expect(pageForPath('/terms/')).toBeUndefined()
    expect(canonicalPath('privacy.html')).toBe('/privacy')
    expect(canonicalPath('404.html')).toBeUndefined()
  })
})
