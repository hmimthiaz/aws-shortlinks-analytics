import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { loadSiteContent, NEUTRAL_SITE } from '../config/site-load.js'
import { DEFAULT_SOURCE_URL, renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'
import { canonicalPath } from '../src/shared/site-pages.js'

const DOMAIN = 'links.example'
const APP_HOST = `app.${DOMAIN}`
const FIXTURE_PATH = 'test/fixtures/site.json'
const fixture = loadSiteContent(FIXTURE_PATH)

const values = (more: Partial<SiteValues> = {}): SiteValues => ({
  domain: DOMAIN,
  contactEmail: `c@${DOMAIN}`,
  operatorName: 'Example Operator',
  mailDomain: `mail.${DOMAIN}`,
  limits: {
    inviteExpiryDays: 3,
    inviteMemoryDays: 90,
    pendingRequestDays: 14,
    rejectionCooldownDays: 30,
    strangerCleanupDays: 7,
    deletedLinkRecoveryDays: 7,
    deletedAccountRecoveryDays: 1,
    editCooldownHours: 24,
    recheckIntervalDays: 7,
    contactMessageDays: 90,
    linksPerUserPerDay: 20,
    linkChecksPerMemberPerDay: 150,
    mcpCallsPerMemberPerMinute: 20,
    mcpCallsPerMemberPerHour: 100,
    mcpCallsPerMemberPerDay: 200,
    mcpStatsCallsPerMemberPerDay: 50,
    mcpConnectionsPerMember: 3,
  },
  appHost: APP_HOST,
  invitesEnabled: false,
  emailsEnabled: false,
  passUtmTags: true,
  site: NEUTRAL_SITE,
  year: 2026,
  ...more,
})

const VALUE_SETS: [string, SiteValues][] = [
  ['neutral defaults', values()],
  [
    'fixture content, GA, contact form, invites and emails on',
    values({
      site: fixture,
      googleAnalyticsId: 'G-TEST1234',
      contactForm: { siteKey: 'site-key' },
      invitesEnabled: true,
      emailsEnabled: true,
    }),
  ],
  ['invites off, no UTM pass-through', values({ invitesEnabled: false, passUtmTags: false })],
  ['MCP published and paused', values({ mcp: { host: `mcp.${DOMAIN}`, paused: true } })],
]

const fixtureOrigins = [
  ...readFileSync(FIXTURE_PATH, 'utf8').matchAll(/https:\/\/[^\s"'()<>]+/g),
].map(([url]) => new URL(url).origin)

const SCRIPT_TAG = /<script\b([^>]*)>/gi
const LD_BLOCK = /<script type="application\/ld\+json">([\s\S]*?)<\/script\s*>/gi
const URL_ATTRIBUTE = /\s(?:href|src|srcset|action|formaction|poster)="([^"]*)"/g
const META_CONTENT = /<meta\b[^>]*\scontent="([^"]*)"/g
const ANCHOR = /<a\b([^>]*)>/g

const attr = (attrs: string, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(attrs)?.[1]

const decode = (value: string): string => value.replaceAll('&amp;', '&')

const isExternal = (href: string): boolean =>
  /^https?:\/\//.test(href) && ![DOMAIN, `www.${DOMAIN}`, APP_HOST].includes(new URL(href).hostname)

function attributeUrls(html: string): string[] {
  const urls: string[] = []
  for (const [, value = ''] of html.matchAll(URL_ATTRIBUTE)) {
    urls.push(...value.split(',').map((part) => part.trim().split(/\s+/)[0] ?? ''))
  }
  for (const [, value = ''] of html.matchAll(META_CONTENT)) urls.push(value)
  return urls.map(decode).filter((url) => url.startsWith('http'))
}

describe.each(VALUE_SETS)('site output: %s', (_name, siteValues) => {
  const site = renderSite(SITE_DIR, siteValues)
  const pages = [...site].filter(([key]) => key.endsWith('.html'))
  const sourceOrigin = new URL(siteValues.site.content.sourceUrl ?? DEFAULT_SOURCE_URL).origin
  const allowedOrigins = new Set([
    `https://${DOMAIN}`,
    `https://${APP_HOST}`,
    sourceOrigin,
    ...(siteValues.site === fixture ? fixtureOrigins : []),
    'https://schema.org',
    'https://opensource.org',
    'https://policies.google.com',
  ])

  it('renders pages', () => {
    expect(pages.length).toBeGreaterThan(0)
  })

  it.each(pages)('%s follows the site-wide rules', (key, html) => {
    expect(html).toContain('<html lang="en">')
    expect(html.match(/<h1\b/g)).toHaveLength(1)
    expect(html).not.toContain('{{')
    expect(html).not.toContain(' style=')
    expect(html).not.toContain('href="#"')

    const scripts = [...html.matchAll(SCRIPT_TAG)].map(([, attrs = '']) => attrs)
    for (const attrs of scripts) {
      const allowed =
        attr(attrs, 'type') === 'application/ld+json' ||
        attr(attrs, 'src') === '/site/assets/consent.js' ||
        attr(attrs, 'src') === '/site/assets/menu.js' ||
        (key === 'contact.html' && attr(attrs, 'src') === '/site/assets/contact.js') ||
        (key === 'mcp.html' && attr(attrs, 'src') === '/site/assets/copy.js')
      expect(allowed, `script ${attrs}`).toBe(true)
    }

    const withoutJsonLd = html.replace(LD_BLOCK, '')
    const scriptSources = scripts
      .map((attrs) => attr(attrs, 'src'))
      .filter((src): src is string => src !== undefined)
      .map((src) => new URL(decode(src), `https://${DOMAIN}/`).href)
    for (const url of [...attributeUrls(withoutJsonLd), ...scriptSources]) {
      expect(allowedOrigins.has(new URL(url).origin), url).toBe(true)
    }

    for (const [, attrs = ''] of html.matchAll(ANCHOR)) {
      const href = attr(attrs, 'href')
      if (href === undefined || !isExternal(decode(href))) continue
      expect(attr(attrs, 'rel')?.split(/\s+/), href).toContain('noopener')
    }

    const blocks = [...html.matchAll(LD_BLOCK)].map(([, body = '']) => body)
    if (canonicalPath(key) === undefined) {
      expect(blocks).toHaveLength(0)
    } else {
      expect(blocks).toHaveLength(1)
      expect(() => JSON.parse(blocks[0] ?? '') as unknown).not.toThrow()
    }
  })

  it('gives every page a unique title', () => {
    const titles = pages.map(([, html]) => /<title>([^<]*)<\/title>/.exec(html)?.[1])
    expect(titles.every(Boolean)).toBe(true)
    expect(new Set(titles).size).toBe(titles.length)
  })
})

const PUBLIC_MARKDOWN = ['index.md', 'about.md', 'contact.md', 'terms.md', 'privacy.md']
const TAG_LIKE = /<[a-z/]/i

const withoutCode = (markdown: string): string =>
  markdown.replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, '')

describe.each(VALUE_SETS)('site Markdown: %s', (_name, siteValues) => {
  const site = renderSite(SITE_DIR, siteValues)
  const mcpPublished = siteValues.mcp !== undefined
  const markdown = [...site].filter(
    ([key]) => key.endsWith('.md') && !key.startsWith('well-known/'),
  )

  it('writes a Markdown copy of each public page and none for error pages', () => {
    expect(markdown.map(([key]) => key).sort()).toEqual(
      [...PUBLIC_MARKDOWN, ...(mcpPublished ? ['mcp.md'] : [])].sort(),
    )
    expect(site.has('404.md')).toBe(false)
  })

  it.each(markdown)('%s is plain Markdown with a title', (_key, text) => {
    expect(text.startsWith('# ')).toBe(true)
    expect(text.endsWith('\n')).toBe(true)
    expect(text.endsWith('\n\n')).toBe(false)
    expect(text).not.toContain('\n\n\n')
    expect(withoutCode(text)).not.toMatch(TAG_LIKE)
  })

  it('has one table of contents in privacy.md and spaced badges in about.md', () => {
    expect(site.get('privacy.md')?.split('On this page')).toHaveLength(2)
    expect(site.get('about.md')).toContain('CloudFront Lambda')
  })

  it('carries the About page first heading', () => {
    const heading = /<main[\s\S]*?<h[1-4][^>]*>([^<]+)</.exec(site.get('about.html') ?? '')?.[1]
    expect(heading).toBeDefined()
    expect(site.get('about.md')).toContain(heading?.trim())
  })
})

describe('URL attribute scan', () => {
  it('ignores xmlns and reads srcset candidates and meta content', () => {
    const html =
      '<svg xmlns="http://www.w3.org/2000/svg"></svg><img srcset="https://a.test/1.png 1x, https://b.test/2.png 2x" /><meta property="og:image" content="https://c.test/x.png" />'
    expect(attributeUrls(html)).toEqual([
      'https://a.test/1.png',
      'https://b.test/2.png',
      'https://c.test/x.png',
    ])
  })
})
