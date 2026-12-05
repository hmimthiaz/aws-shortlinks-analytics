import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE, type LoadedSite } from '../config/site-load.js'
import { PAGE_META, renderHead } from '../lib/site/head.js'
import type { PageContext } from '../lib/site/sections.js'
import type { HtmlValues, SiteValues } from '../lib/site-bucket.js'
import { canonicalPath, type SitePageFile } from '../src/shared/site-pages.js'

const values = (site: LoadedSite = NEUTRAL_SITE, gaId?: string): SiteValues =>
  ({
    domain: 'example.com',
    googleAnalyticsId: gaId,
    site,
  }) as SiteValues

function head(file: SitePageFile, site?: LoadedSite, gaId?: string): string {
  const ctx: PageContext = {
    file,
    values: values(site, gaId),
    link: { domain: 'example.com', appHost: 'app.example.com' },
    html: {} as HtmlValues,
    sourceUrl: '',
    indexed: canonicalPath(file) !== undefined,
  }
  return renderHead(ctx)
}

const errorPages: SitePageFile[] = ['404.html', 'link-disabled.html', 'link-removed.html']
const indexedPages: SitePageFile[] = [
  'index.html',
  'about.html',
  'contact.html',
  'terms.html',
  'privacy.html',
]

const customSite: LoadedSite = {
  content: { socialImage: 'card.png' },
  images: new Map([
    [
      'card.png',
      {
        name: 'card.png',
        bytes: Buffer.from('x'),
        width: 800,
        height: 400,
      },
    ],
  ]),
}

describe('renderHead', () => {
  it('gives each page one title and one description, unique titles', () => {
    const titles = new Set<string>()
    for (const file of Object.keys(PAGE_META) as SitePageFile[]) {
      const html = head(file)
      expect(html.match(/<title>/g)).toHaveLength(1)
      expect(html.match(/<meta name="description"/g)).toHaveLength(1)
      titles.add(/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '')
    }
    expect(titles.size).toBe(9)
  })

  it('keeps descriptions within 160 characters', () => {
    for (const meta of Object.values(PAGE_META)) {
      expect(meta.description('example.com').length).toBeLessThanOrEqual(160)
    }
  })

  it('declares canonical and all share tags on indexed pages', () => {
    for (const file of indexedPages) {
      const html = head(file)
      expect(html, file).toContain(
        `<link rel="canonical" href="https://example.com${canonicalPath(file)}" />`,
      )
      expect(html, file).not.toContain('noindex')
      for (const key of [
        'og:type',
        'og:site_name',
        'og:title',
        'og:description',
        'og:url',
        'og:image',
        'og:image:width',
        'og:image:height',
        'og:image:alt',
        'og:locale',
        'twitter:card',
        'twitter:title',
        'twitter:description',
        'twitter:image',
        'twitter:image:alt',
      ]) {
        expect(html, `${file} ${key}`).toContain(`"${key}" content=`)
      }
    }
  })

  it('uses the absolute default card at 1200 by 630', () => {
    const html = head('index.html')
    expect(html).toContain(
      '<meta property="og:image" content="https://example.com/site/assets/brand/social-card.png" />',
    )
    expect(html).toContain('<meta property="og:image:width" content="1200" />')
    expect(html).toContain('<meta property="og:image:height" content="630" />')
    expect(html).toContain('<meta property="og:image:alt" content="Short links, by invitation" />')
  })

  it('uses the custom social image and its size', () => {
    const html = head('index.html', customSite)
    expect(html).toContain(
      '<meta property="og:image" content="https://example.com/site/assets/custom/card.png" />',
    )
    expect(html).toContain('<meta property="og:image:width" content="800" />')
    expect(html).toContain('<meta property="og:image:height" content="400" />')
    expect(html).toContain('<meta property="og:image:alt" content="example.com" />')
    expect(html).toContain(
      '<meta name="twitter:image" content="https://example.com/site/assets/custom/card.png" />',
    )
  })

  it('marks about as a profile only when an operator is set', () => {
    const withOperator: LoadedSite = { content: { operator: {} }, images: new Map() }
    expect(head('about.html', withOperator)).toContain(
      '<meta property="og:type" content="profile" />',
    )
    expect(head('about.html')).toContain('<meta property="og:type" content="website" />')
    expect(head('index.html', withOperator)).toContain('content="website"')
  })

  it('keeps error pages out of the index, without share tags or analytics', () => {
    for (const file of errorPages) {
      const html = head(file, undefined, 'G-TEST1234')
      expect(html, file).toContain('<meta name="robots" content="noindex" />')
      expect(html, file).not.toContain('og:')
      expect(html, file).not.toContain('rel="canonical"')
      expect(html, file).not.toContain('consent.js')
    }
  })

  it('adds the analytics script only on indexed pages with an id', () => {
    const tag = '<script src="/site/assets/consent.js" data-ga-id="G-TEST1234" defer></script>'
    for (const file of indexedPages) {
      expect(head(file, undefined, 'G-TEST1234'), file).toContain(tag)
      expect(head(file), file).not.toContain('consent.js')
    }
  })

  it('loads the menu script deferred on every page', () => {
    for (const file of [...indexedPages, ...errorPages]) {
      expect(head(file), file).toContain('<script src="/site/assets/menu.js" defer></script>')
    }
  })

  it('preloads the font before the stylesheet and uses no inline style', () => {
    const html = head('index.html')
    expect(html.indexOf('rel="preload"')).toBeGreaterThan(-1)
    expect(html.indexOf('rel="preload"')).toBeLessThan(html.indexOf('rel="stylesheet"'))
    expect(html).not.toContain('style=')
  })

  it('escapes attribute values', () => {
    const html = head('index.html', undefined, 'G"<x>')
    expect(html).toContain('data-ga-id="G&quot;&lt;x&gt;"')
  })

  it('rejects a page it has no metadata for', () => {
    expect(() => head('other.html' as SitePageFile)).toThrow('No head metadata')
  })
})
