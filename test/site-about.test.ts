import { describe, expect, it } from 'vitest'
import { loadSiteContent, NEUTRAL_SITE, type LoadedSite } from '../config/site-load.js'
import { renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'

const values = (site: LoadedSite): SiteValues => ({
  domain: 'example.com',
  contactEmail: 'c@example.com',
  operatorName: 'Example Operator',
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
  site,
  year: 2026,
})

const about = (site: LoadedSite): string =>
  renderSite(SITE_DIR, values(site)).get('about.html') ?? ''

const fixture = loadSiteContent('test/fixtures/site.json')
const networks = ['linkedin', 'github', 'x', 'instagram', 'youtube'] as const
const fiveSocials: LoadedSite = {
  ...fixture,
  content: {
    ...fixture.content,
    operator: {
      ...fixture.content.operator,
      socials: networks.map((network) => ({ network, url: `https://${network}.example.org/me` })),
    },
  },
}

describe('about page, neutral', () => {
  const html = about(NEUTRAL_SITE)

  it('has the default title, intro and independence line and no operator card', () => {
    expect(html).toContain('<link rel="canonical" href="https://example.com/about" />')
    expect(html).toContain('>About example.com</h1>')
    expect(html).toContain('example.com runs aws-shortlinks-analytics')
    expect(html).toContain('example.com is an independent project, not affiliated')
    expect(html).toContain('href="/terms#independence"')
    expect(html).not.toContain('rel="me"')
    expect(html).not.toContain('size-14')
    expect(html).not.toContain('{{')
  })

  it('has one h1, the principles, how it is built and the contact card', () => {
    expect(html.match(/<h1\b/g)).toHaveLength(1)
    for (const text of [
      'Invite-only, on purpose',
      'Counts, not people',
      'Open by default',
      "How it's built",
      'View on GitHub',
      'Run your own',
      'id="contact"',
      'Get in touch',
      'href="/contact"',
    ]) {
      expect(html).toContain(text)
    }
  })

  it('only mentions cookies on redirects', () => {
    for (const match of html.matchAll(/cookies/g)) {
      expect(html.slice(match.index, match.index + 20)).toContain('cookies on redirects')
    }
  })
})

describe('about page, content file', () => {
  const html = about(fiveSocials)

  it('uses the title, blocks and custom disclaimer', () => {
    expect(html).toContain('>About this site</h1>')
    expect(html).toContain('A neutral paragraph with a')
    expect(html).toContain('This is an independent project.')
    expect(html).not.toContain('is an independent project, not affiliated')
    expect(html).not.toContain('runs aws-shortlinks-analytics')
  })

  it('shows the operator card with initials, a linked name and five social links', () => {
    expect(html).toContain('aria-hidden="true">EO</div>')
    expect(html).toContain(
      '<a class="font-semibold" href="https://example.com">Example Operator</a>',
    )
    expect(html).toContain('Example operator of this deployment.')
    const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'))
    const socials = main.match(/<a href="[^"]*" rel="me noopener noreferrer"[^>]*>/g) ?? []
    expect(socials).toHaveLength(5)
    expect(html).not.toContain('— Example Operator')
  })
})

describe('about page, signature without an operator', () => {
  it('renders the signature line', () => {
    const site: LoadedSite = {
      ...NEUTRAL_SITE,
      content: { about: { signature: 'A & B' } },
    }
    expect(about(site)).toContain('<p class="mt-6 font-semibold">— A &amp; B</p>')
  })
})
