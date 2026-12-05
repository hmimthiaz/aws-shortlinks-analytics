import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE } from '../config/site-load.js'
import { renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'
import { lucideIcon } from '../lib/site/icons.js'

const values = (more: Partial<SiteValues> = {}): SiteValues => ({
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
  invitesEnabled: false,
  emailsEnabled: false,
  passUtmTags: true,
  site: NEUTRAL_SITE,
  year: 2026,
  ...more,
})

const site = renderSite(SITE_DIR, values())
const withGa = renderSite(SITE_DIR, values({ googleAnalyticsId: 'G-TEST1234' }))

const PAGES = {
  '404.html': {
    label: '404 · LINK NOT FOUND',
    headline: "This short link doesn't exist.",
    line: 'Check it was typed correctly. If someone sent it to you, ask them for the full address.',
    icon: 'link-2-off',
  },
  'link-disabled.html': {
    label: '410 · LINK PAUSED',
    headline: 'This link is paused.',
    line: 'The person who made it has switched it off for now. It may come back, so try again later or ask them for the full address.',
    icon: 'pause',
  },
  'link-removed.html': {
    label: '410 · LINK REMOVED',
    headline: 'This link is no longer available.',
    line: "It has been removed and won't take you anywhere. If someone sent it to you, ask them for the full address.",
    icon: 'link-2-off',
  },
} as const

// Prettier wraps the templates' markup across lines; compare on one line.
const squash = (html: string): string =>
  html.replace(/\s+/g, ' ').replace(/> /g, '>').replace(/ </g, '<')
const mainOf = (html: string): string => /<main[\s\S]*?<\/main>/.exec(html)?.[0] ?? ''
const text = (html: string): string =>
  mainOf(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')

describe('error pages', () => {
  for (const [file, page] of Object.entries(PAGES)) {
    describe(file, () => {
      const html = site.get(file) ?? ''

      const squashed = squash(html)

      it('shows the exact label, headline and line', () => {
        expect(squashed).toContain(
          squash(
            `<p class="mt-6 font-mono text-sm tracking-widest text-base-content/50">${page.label}</p>`,
          ),
        )
        expect(squashed).toContain(
          squash(`<h1 class="mt-2 text-4xl font-extrabold tracking-tight">${page.headline}</h1>`),
        )
        expect(squashed).toContain(squash(`<p class="mt-4 text-base-content/70">${page.line}</p>`))
      })

      it('has one h1 and the icon tile with the named icon', () => {
        expect(html.match(/<h1[\s>]/g)).toHaveLength(1)
        expect(squashed).toContain(
          squash(
            `<div class="icon-tile !size-16 !rounded-2xl" aria-hidden="true">${lucideIcon(page.icon, 'size-8 text-base-content/60')}</div>`,
          ),
        )
      })

      it('is noindex', () => {
        expect(html).toContain('<meta name="robots" content="noindex" />')
      })

      it('links to contact and offers the two buttons', () => {
        expect(squashed).toContain(
          squash(
            '<p class="mt-6 text-sm text-base-content/60">Questions about a link? <a class="link" href="/contact">Contact us</a>.</p>',
          ),
        )
        expect(squashed).toMatch(/<a href="\/" class="btn btn-primary">Go to [^<{]+<\/a>/)
        expect(squashed).toMatch(/<a href="\/about" class="btn btn-ghost">What is [^<{]+\?<\/a>/)
      })

      it('has no analytics, even with a GA id', () => {
        const gaHtml = withGa.get(file) ?? ''
        expect(gaHtml).not.toContain('consent.js')
        expect(gaHtml).not.toContain('data-cookie-settings')
        expect(gaHtml).toContain('<meta name="robots" content="noindex" />')
      })
    })
  }

  it('keeps the paused page free of safety wording', () => {
    expect(text(site.get('link-disabled.html') ?? '')).not.toMatch(/safe|safety/i)
  })

  it('gives no reason for a removed link', () => {
    expect(text(site.get('link-removed.html') ?? '')).not.toMatch(/safety|blocked|deleted/i)
  })

  it('never says "case" on the 404 page', () => {
    expect(text(site.get('404.html') ?? '')).not.toMatch(/case/i)
  })
})
