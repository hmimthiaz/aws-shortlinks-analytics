import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE, type LoadedSite } from '../config/site-load.js'
import { renderFooterNote } from '../lib/site/chrome.js'
import { DEFAULT_SOURCE_URL, renderSite, type SiteValues } from '../lib/site-bucket.js'

const values = (
  more: Partial<SiteValues> = {},
  content: LoadedSite['content'] = {},
): SiteValues => ({
  domain: 'example.com',
  contactEmail: 'c@example.com',
  operatorName: 'Operator',
  mailDomain: 'mail.example.com',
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
  appHost: 'app.example.com',
  invitesEnabled: true,
  emailsEnabled: false,
  passUtmTags: true,
  site: { ...NEUTRAL_SITE, content },
  year: 2026,
  ...more,
})

const PAGE = '<body>{{SECTION:header}}{{SECTION:footer}}</body>'

function render(
  file: string,
  more: Partial<SiteValues> = {},
  content: LoadedSite['content'] = {},
): string {
  const dir = mkdtempSync(join(tmpdir(), 'chrome-'))
  mkdirSync(join(dir, 'partials'))
  writeFileSync(join(dir, 'partials', 'analytics-policy.html'), 'policy')
  writeFileSync(join(dir, file), PAGE)
  return renderSite(dir, values(more, content)).get(file) ?? ''
}

describe('site chrome', () => {
  it('marks the current page in the nav on About only', () => {
    const about = render('about.html')
    expect(about.match(/aria-current="page"/g)).toHaveLength(2)
    expect(about).toMatch(/<a href="\/about" class="font-semibold" aria-current="page">/)
    expect(about).not.toMatch(/<a href="\/contact"[^>]*aria-current/)
    expect(render('terms.html')).not.toContain('aria-current')
  })

  it('renders one header and one footer per page', () => {
    const html = render('terms.html')
    expect(html.match(/<footer\b/g)).toHaveLength(1)
    expect(html.match(/class="sticky top-0/g)).toHaveLength(1)
    expect(html).toContain('example<span class="text-base-content/50">.com</span>')
    expect(html).toContain('© 2026 example.com')
    expect(html).not.toContain('{{')
  })

  it('shows the cookie button only on indexed pages with a GA id', () => {
    expect(render('terms.html', { googleAnalyticsId: 'G-TEST1234' })).toContain(
      'data-cookie-settings',
    )
    expect(render('404.html', { googleAnalyticsId: 'G-TEST1234' })).not.toContain(
      'data-cookie-settings',
    )
    expect(render('terms.html')).not.toContain('data-cookie-settings')
  })

  it('drops Request an invite everywhere when invites are off', () => {
    expect(render('index.html')).toContain('Request an invite')
    expect(render('index.html', { invitesEnabled: false })).not.toContain('Request an invite')
  })

  it('renders five social icon links that open in a new tab', () => {
    const socials = (['linkedin', 'github', 'x', 'instagram', 'youtube'] as const).map(
      (network) => ({ network, url: `https://example.org/${network}` }),
    )
    const html = render('index.html', {}, { operator: { socials } })
    expect(html.match(/rel="me noopener noreferrer"/g)).toHaveLength(5)
    expect(html.match(/ target="_blank">/g)?.length).toBeGreaterThanOrEqual(5)
    expect(html).toContain('aria-label="LinkedIn" title="LinkedIn"')
    expect(render('index.html')).not.toContain('rel="me')
  })

  it('points GitHub links at the source URL and Run your own at the deploy guide', () => {
    const fallback = render('index.html')
    expect(fallback.match(new RegExp(`href="${DEFAULT_SOURCE_URL}"`, 'g'))).toHaveLength(3)
    expect(fallback).toContain(`href="${DEFAULT_SOURCE_URL}/blob/main/docs/deploy/README.md"`)
    const custom = render('index.html', {}, { sourceUrl: 'https://git.example.org/me/repo' })
    expect(custom.match(/href="https:\/\/git\.example\.org\/me\/repo"/g)).toHaveLength(3)
    expect(custom).toContain(
      'href="https://git.example.org/me/repo/blob/main/docs/deploy/README.md"',
    )
  })

  it('renders the footer note with a heart and flag', () => {
    const html = render('index.html', {}, { footerNote: 'Made with {heart} in {flag:ae}' })
    expect(html).toContain('aria-label="love"')
    expect(html).toContain('aria-label="United Arab Emirates"')
  })
})

describe('footer MCP link', () => {
  it('links /mcp only when published', () => {
    expect(render('index.html')).not.toContain('href="/mcp')
    const mcp = { host: 'mcp.example.com', paused: false }
    expect(render('index.html', { mcp })).toContain('href="/mcp"')
  })
})

describe('header MCP link', () => {
  const mcp = { host: 'mcp.example.com', paused: false }
  const navItems = (html: string) =>
    [...html.matchAll(/<ul [^>]*class="menu[^"]*"[^>]*>(.*?)<\/ul>/g)].map((m) =>
      [...(m[1] ?? '').matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((a) => a[2]),
    )

  it('lists AI apps between Features and About, in the bar and the phone menu, once published', () => {
    for (const items of navItems(render('index.html', { mcp })))
      expect(items.slice(0, 4)).toEqual(['Features', 'AI apps', 'About', 'Contact'])
    for (const items of navItems(render('index.html')))
      expect(items.slice(0, 3)).toEqual(['Features', 'About', 'Contact'])
    expect(navItems(render('index.html', { mcp }))).toHaveLength(2)
  })

  it('marks AI apps as the current page on the MCP page', () => {
    expect(render('mcp.html', { mcp })).toMatch(
      /<a href="\/mcp" class="font-semibold" aria-current="page">AI apps<\/a>/,
    )
  })
})

describe('renderFooterNote', () => {
  it('renders text, heart and flag parts', () => {
    const html = renderFooterNote('Made with {heart} in Dubai, UAE {flag:ae}')
    expect(html).toContain('Made with ')
    expect(html).toContain('aria-label="love"')
    expect(html).toContain('<svg')
  })

  it('formats inline text around tokens', () => {
    expect(renderFooterNote('a **b** {heart}')).toContain('<strong>b</strong>')
  })

  it('names the field on an unknown flag', () => {
    expect(() => renderFooterNote('x {flag:zz}')).toThrow('footerNote: Unknown flag code: zz')
  })
})
