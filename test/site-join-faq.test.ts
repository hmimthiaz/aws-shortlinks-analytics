import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE, type LoadedSite } from '../config/site-load.js'
import { pageContext, renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'
import { faqItems } from '../lib/site/faq.js'
import type { PageContext } from '../lib/site/sections.js'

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

const section = (html: string, id: string): string => {
  const start = html.indexOf(`<section id="${id}"`)
  expect(start).toBeGreaterThan(-1)
  return html.slice(start, html.indexOf('</section>', start))
}

const context = (content: LoadedSite['content'] = {}): PageContext =>
  pageContext('index.html', values({}, content))

describe('how to join', () => {
  it('has four steps with invites on and fills the day counts', () => {
    const how = section(home(), 'how')
    expect(how.match(/<li>/g)).toHaveLength(4)
    for (const n of ['01', '02', '03', '04']) expect(how).toContain(`>${n}</span>`)
    expect(how).toContain('within 3 days and')
    expect(how).toContain('open for 14 days while')
    expect(how).toContain('No passwords, no long forms.')
    expect(how).toContain('Start with step 1')
    expect(how).toContain("Sign in again once you're approved.")
  })

  it('mentions the email when emails are on', () => {
    const how = section(home({ emailsEnabled: true }), 'how')
    expect(how).toContain('you get an email and can start.')
    expect(how).not.toContain('Sign in again once')
  })

  it('keeps only sign-in and first link, numbered 01 and 02, with invites off', () => {
    const how = section(home({ invitesEnabled: false }), 'how')
    expect(how.match(/<li>/g)).toHaveLength(2)
    expect(how).toContain('>01</span>')
    expect(how).toContain('>02</span>')
    expect(how).not.toContain('>03</span>')
    expect(how).toContain('Sign in with Google')
    expect(how).toContain('Share your first link')
    expect(how).toContain('Joining is currently closed. Members can still sign in.')
    expect(how).not.toContain('Accept an invite')
  })
})

describe('faq', () => {
  it('has the four built-in questions in order, using details and summary', () => {
    const faq = section(home(), 'faq')
    expect(faq.match(/<details class="collapse collapse-arrow/g)).toHaveLength(4)
    expect(faq.match(/<summary class="collapse-title font-semibold">/g)).toHaveLength(4)
    expect(faq.indexOf('Is a link safe?')).toBeLessThan(faq.indexOf('What do you record'))
    expect(faq).toContain('checked again weekly while')
    expect(faq).toContain('href="/contact"')
    expect(faq).toContain('Ask a member to invite you')
  })

  it('shows the closed answer to the invite question with invites off', () => {
    const faq = section(home({ invitesEnabled: false }), 'faq')
    expect(faq).toContain('Joining is currently closed. Members can still sign in.')
    expect(faq).not.toContain('Ask a member to invite you')
  })

  it('appends extra questions last, escaped, with plain text answers', () => {
    const items = faqItems(
      context({
        home: {
          extraFaq: [
            { q: 'Why <b>this</b>?', a: 'Because it works & is [free](https://example.com/free).' },
            { q: 'Second?', a: 'Yes.' },
          ],
        },
      }),
    )
    expect(items).toHaveLength(6)
    expect(items[0]?.q).toBe('Is a link safe?')
    expect(items[4]?.q).toContain('&lt;b&gt;this&lt;/b&gt;')
    expect(items[5]?.q).toBe('Second?')
    for (const item of items) expect(item.text).not.toMatch(/<[a-z/]/i)
    expect(items[4]?.text).toContain('works & is free.')
  })

  it('leaves link decoration to the page and keeps the plain text answer clean', () => {
    const items = faqItems(
      context({ home: { extraFaq: [{ q: 'Docs?', a: 'See [docs](https://other.org/docs).' }] } }),
    )
    expect(items[4]?.html).not.toContain('(opens in a new tab)')
    expect(items[4]?.text).toBe('See docs.')
    expect(
      section(
        home(
          {},
          { home: { extraFaq: [{ q: 'Docs?', a: 'See [docs](https://other.org/docs).' }] } },
        ),
        'faq',
      ).match(/href="https:\/\/other\.org\/docs" rel="noopener noreferrer" target="_blank"/g),
    ).toHaveLength(1)
  })
})
