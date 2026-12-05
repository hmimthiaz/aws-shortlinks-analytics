import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE } from '../config/site-load.js'
import { renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'

type Limits = SiteValues['limits']

const values = (more: Partial<SiteValues> = {}, limits: Partial<Limits> = {}): SiteValues => ({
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
    ...limits,
  },
  appHost: 'app.example.com',
  invitesEnabled: true,
  emailsEnabled: false,
  passUtmTags: true,
  site: NEUTRAL_SITE,
  year: 2026,
  ...more,
})

const features = (more: Partial<SiteValues> = {}, limits: Partial<Limits> = {}): string => {
  const html = renderSite(SITE_DIR, values(more, limits)).get('index.html') ?? ''
  const start = html.indexOf('<section id="features"')
  expect(start).toBeGreaterThan(-1)
  return html.slice(start, html.indexOf('</section>', start) + '</section>'.length)
}

const articles = (html: string): string[] => html.match(/<article class="[^"]*"/g) ?? []

describe('home features', () => {
  it('renders the seven cards with UTM pass-through on', () => {
    const html = features()
    expect(html).toContain('Everything a short link should do. Nothing creepy.')
    expect(html).toContain('Click stats per link')
    expect(html).toContain('No IP addresses stored')
    expect(html).toContain('Campaign-ready')
    expect(html).toContain('example.com/m3xw9pe')
    expect(html).toContain('restore it within 7 days')
    expect(articles(html)).toEqual([
      '<article class="bento-card md:col-span-4"',
      '<article class="bento-card md:col-span-2"',
      '<article class="bento-card md:col-span-2"',
      '<article class="bento-card md:col-span-2"',
      '<article class="bento-card md:col-span-2"',
      '<article class="bento-card md:col-span-4"',
      '<article class="bento-card md:col-span-2"',
    ])
  })

  it('drops Campaign-ready and widens cards 3 and 4 with UTM pass-through off', () => {
    const html = features({ passUtmTags: false })
    expect(html).not.toContain('Campaign-ready')
    expect(html).not.toContain('utm_source')
    expect(articles(html).slice(2)).toEqual([
      '<article class="bento-card md:col-span-3"',
      '<article class="bento-card md:col-span-3"',
      '<article class="bento-card md:col-span-4"',
      '<article class="bento-card md:col-span-2"',
    ])
  })

  it.each([
    [false, false, 6],
    [true, false, 7],
    [false, true, 7],
    [true, true, 8],
  ])('lays out utm %s mcp %s as %i cards in rows of six', (utm, mcp, count) => {
    const html = features({
      passUtmTags: utm,
      ...(mcp ? { mcp: { host: 'mcp.example.com', paused: false } } : {}),
    })
    const tags = articles(html)
    expect(tags).toHaveLength(count)
    const spans = tags.map((t) => Number(/md:col-span-(\d)/.exec(t)?.[1]))
    expect(spans.reduce((a, b) => a + b, 0) % 6).toBe(0)
    let row = 0
    for (const span of spans) {
      row += span
      expect(row).toBeLessThanOrEqual(6)
      if (row === 6) row = 0
    }
    expect(row).toBe(0)
    expect(html).toContain('QR codes')
    expect(html).toContain('<svg')
    expect(html).not.toContain('qr-code')
    expect(html).toContain('<b>Delete</b>')
    expect(html.includes('Works with your AI')).toBe(mcp)
    expect(html).not.toContain('Cursor')
    expect(html.includes('href="/mcp"')).toBe(mcp)
  })

  it.each([
    [7, 'weekly'],
    [14, 'every 14 days'],
    [1, 'every day'],
  ])('words a re-check interval of %i days as %s', (days, cadence) => {
    const html = features({}, { recheckIntervalDays: days })
    expect(html).toContain(`and again ${cadence} while it's being clicked.`)
    expect(html).toContain(`re-checked ${cadence}`)
  })

  it.each([
    [0, 'Change where a link goes at any time, pause it'],
    [1, 'Change where a link goes once an hour, pause it'],
    [24, 'Change where a link goes once every 24 hours, pause it'],
  ])('words an edit cooldown of %i hours', (hours, wording) => {
    expect(features({}, { editCooldownHours: hours })).toContain(wording)
  })

  it('shows the invite pill and invite wording when invites are on', () => {
    const html = features()
    expect(html).toContain('sara@example.com invited you to example.com')
    expect(html).toContain('the admin reviews every request.')
  })

  it('says joining is closed and drops the invite pill when invites are off', () => {
    const html = features({ invitesEnabled: false })
    expect(html).toContain('Only members can sign in. Joining is currently closed.')
    expect(html).not.toContain('invite-pill')
    expect(html).not.toContain('invited you')
  })

  it('has no inline styles, no slugs and no bare "no cookies" claim', () => {
    for (const html of [features(), features({ passUtmTags: false, invitesEnabled: false })]) {
      expect(html).not.toContain('style=')
      expect(html).not.toMatch(/slug/i)
      expect(html).not.toMatch(/no cookies(?! on redirects)/i)
    }
  })

  it('hides every illustration from assistive technology', () => {
    const html = features()
    expect(html.match(/class="bento-art[^"]*" aria-hidden="true"/g)).toHaveLength(7)
  })
})
