import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE, type LoadedSite } from '../config/site-load.js'
import { renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'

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

const home = (more: Partial<SiteValues> = {}, content: LoadedSite['content'] = {}): string =>
  renderSite(SITE_DIR, values(more, content)).get('index.html') ?? ''

describe('home hero', () => {
  it('uses the default strings', () => {
    const html = home()
    expect(html).toContain('Invite-only · No IP addresses stored')
    expect(html).toContain('Short links with')
    expect(html).toContain('click stats.')
    expect(html).toContain('counted without storing anyone&#39;s IP address.')
    expect(html).toContain('Request an invite')
    expect(html).toContain('Sign in with Google')
    expect(html).toContain('Already a member? Sign in.')
  })

  it('replaces exactly the four overridden strings', () => {
    const html = home(
      {},
      {
        home: {
          badge: 'Badge words',
          headline: 'Headline words',
          headlineAccent: 'Accent words',
          intro: 'Intro words',
        },
      },
    )
    for (const text of ['Badge words', 'Headline words', 'Accent words', 'Intro words']) {
      expect(html).toContain(text)
    }
    expect(html).not.toContain('Invite-only · No IP addresses stored')
    expect(html).not.toContain('Short links with')
    expect(html).not.toContain('>click stats.<')
    expect(html).toContain('Sign in with Google')
    expect(html).toContain("That's everything")
  })

  it('escapes markup in an override', () => {
    const html = home({}, { home: { intro: '<b>x</b>' } })
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(html).not.toContain('<b>x</b>')
  })

  it('drops the invite button and shows the closed line when invites are off', () => {
    const html = home({ invitesEnabled: false })
    expect(html).not.toContain('Request an invite')
    expect(html).toContain('Joining is currently closed. Members can still sign in.')
    expect(html).toContain('Sign in with Google')
  })
})

describe('home product picture', () => {
  const html = home()

  it('is an image with a label, and uses no inline style', () => {
    expect(html.replace(/\s+/g, ' ')).toContain(
      'role="img" aria-label="Example of the app: a list of short links and a click chart"',
    )
    expect(html).not.toContain('style=')
    expect(html).toMatch(/>\s*app\.example\.com\s*</)
  })

  it('shows four random-looking codes of seven characters', () => {
    const codes = [...html.matchAll(/example\.com\/([a-z0-9]{7})\b/g)].map((m) => m[1] ?? '')
    expect(new Set(codes).size).toBe(4)
    for (const code of codes) expect(code).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]{7}$/)
  })

  it('has one paused row and the footer line', () => {
    expect(html.match(/>Paused</g)).toHaveLength(1)
    expect(html).toContain('Showing 4 links')
    expect(html).toContain('Human clicks')
    expect(html).toContain('Bot hits')
    expect(html).toContain('Best day')
  })
})

describe('home closing call to action', () => {
  it('uses the default headline and sub-line', () => {
    const html = home()
    expect(html).toContain('Got an invite? Sign in to start.')
    expect(html).toContain(
      'No invite yet? Sign in and ask to join; the admin reviews every request.',
    )
  })

  it('takes the headline override', () => {
    const html = home({}, { home: { closingHeadline: 'Come on in' } })
    expect(html).toContain('Come on in')
    expect(html).not.toContain('Got an invite? Sign in to start.')
  })

  it('shows the closed line and no invite request when invites are off', () => {
    const html = home({ invitesEnabled: false })
    expect(html).not.toContain('No invite yet?')
    expect(html).not.toContain('Request an invite')
  })

  it('has exactly one h1 and links the band to the source and the README', () => {
    const html = home()
    expect(html.match(/<h1\b/g)).toHaveLength(1)
    expect(html).toContain('Run your own on AWS.')
    expect(html).toContain('git clone ')
    expect(html).toMatch(/<a\s+href="https:[^"]+"\s+class="btn border-0[^>]*>\s*View on GitHub/)
    expect(html).toMatch(/<a\s+href="[^"]+\/README\.md"[^>]*>\s*Read the setup guide/)
  })
})
