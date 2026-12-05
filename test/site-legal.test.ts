import { describe, expect, it } from 'vitest'
import { loadSiteContent, NEUTRAL_SITE, type LoadedSite } from '../config/site-load.js'
import { renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'

const values = (site: LoadedSite, more: Partial<SiteValues> = {}): SiteValues => ({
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
  ...more,
})

const terms = (site: LoadedSite, more: Partial<SiteValues> = {}): string =>
  (renderSite(SITE_DIR, values(site, more)).get('terms.html') ?? '').replace(/\s+/g, ' ')

const fixture = loadSiteContent('test/fixtures/site.json')
const withExtras: LoadedSite = {
  ...fixture,
  content: {
    ...fixture.content,
    legal: {
      terms: {
        independenceExtra: 'This service is run independently.',
        extraBlocks: [{ type: 'paragraph', text: 'Extra terms paragraph.' }],
      },
      privacy: {
        extraBlocks: [
          { type: 'heading', text: 'Extra *privacy* heading' },
          { type: 'paragraph', text: 'Extra privacy paragraph.' },
          { type: 'heading', text: 'Extra *privacy* heading' },
        ],
      },
    },
  },
}

describe('terms page', () => {
  const html = terms(NEUTRAL_SITE)

  it('keeps the existing facts and has one h1', () => {
    expect(html).toContain('phishing')
    expect(html).toContain('as is')
    expect(html.match(/<h1[ >]/g)).toHaveLength(1)
    expect(html).toContain('>Terms of use</h1>')
    expect(html).not.toContain('{{')
  })

  it('has the Independence text with the site name filled in', () => {
    expect(html).toContain(
      'example.com is an independent service run by Example Operator. It is not affiliated with, endorsed by or sponsored by any government, government entity, company or brand.',
    )
    expect(html).toContain(
      'does not mean its owner is connected to example.com, or example.com to them. Names and trademarks of others belong to their owners.',
    )
  })

  it('has the impersonation bullet', () => {
    expect(html).toContain(
      'impersonating any government, government entity, company or brand, or pretending to be official;',
    )
  })

  it('has an id on every h2 and lists them in order in the aside', () => {
    const ids = ['independence', 'acceptable-use', 'removal', 'no-warranty', 'changes', 'contact']
    expect([...html.matchAll(/<h2 id="([^"]+)"/g)].map((m) => m[1])).toEqual(ids)
    expect([...html.matchAll(/<li><a href="#([^"]+)">/g)].map((m) => m[1])).toEqual(ids)
  })

  it('uses a mailto link when the contact form is off', () => {
    expect(html).toContain('href="mailto:c@example.com"')
    expect(html).not.toContain('the contact form')
  })
})

describe('terms page with the contact form on', () => {
  const html = terms(NEUTRAL_SITE, { contactForm: { siteKey: 'key' } })

  it('points to the contact form instead of an email address', () => {
    expect(html).not.toContain('mailto:')
    expect(html).toContain(
      'Questions or reports: <a class="link" href="/contact">the contact form</a>.',
    )
  })
})

describe('terms page with site content', () => {
  const html = terms(withExtras)

  it('links the operator name to the operator url in both mentions', () => {
    const link = '<a class="link" href="https://example.com">Example Operator</a>'
    expect(html.split(link)).toHaveLength(3)
  })

  it('renders the independence extra inside the Independence section', () => {
    const extra = html.indexOf('<p>This service is run independently.</p>')
    expect(extra).toBeGreaterThan(html.indexOf('id="independence"'))
    expect(extra).toBeLessThan(html.indexOf('id="acceptable-use"'))
  })

  it('appends the extra blocks after the Contact section', () => {
    expect(html.indexOf('Extra terms paragraph.')).toBeGreaterThan(html.indexOf('id="contact"'))
  })

  it('gives an extra heading an id and lists it after the built-in headings', () => {
    const page = terms({
      ...withExtras,
      content: {
        ...withExtras.content,
        legal: { terms: { extraBlocks: [{ type: 'heading', text: 'Extra *terms* heading' }] } },
      },
    })
    expect(page).toContain('<h2 id="extra-terms-heading" class="')
    expect([...page.matchAll(/<li><a href="#([^"]+)">/g)].map((m) => m[1])).toEqual([
      'independence',
      'acceptable-use',
      'removal',
      'no-warranty',
      'changes',
      'contact',
      'extra-terms-heading',
    ])
    expect(page).toContain('<li><a href="#extra-terms-heading">Extra terms heading</a></li>')
  })
})

const privacy = (more: Partial<SiteValues> = {}): string =>
  (renderSite(SITE_DIR, values(NEUTRAL_SITE, more)).get('privacy.html') ?? '').replace(/\s+/g, ' ')

describe('privacy page extra blocks', () => {
  const page = (site: LoadedSite): string =>
    (renderSite(SITE_DIR, values(site)).get('privacy.html') ?? '').replace(/\s+/g, ' ')

  it('appends the extra blocks after the Changes section', () => {
    const html = page(withExtras)
    expect(html.indexOf('Extra privacy paragraph.')).toBeGreaterThan(html.indexOf('id="changes"'))
  })

  it('gives the extra headings ids and lists their text in both tables of contents', () => {
    const html = page(withExtras)
    for (const id of ['extra-privacy-heading', 'extra-privacy-heading-2']) {
      expect(html).toContain(`<h2 id="${id}" class="`)
      expect(html.split(`<li><a href="#${id}">Extra privacy heading</a></li>`)).toHaveLength(3)
    }
  })

  it('lists a heading that holds a link as text, never a link inside a link', () => {
    const linked: LoadedSite = {
      ...withExtras,
      content: {
        ...withExtras.content,
        legal: {
          privacy: {
            extraBlocks: [{ type: 'heading', text: 'Read [the docs](https://e.com) & more' }],
          },
        },
      },
    }
    const html = page(linked)
    const id = 'read-the-docs-more'
    expect(html).toContain(`<h2 id="${id}" class="`)
    expect(html.split(`<li><a href="#${id}">Read the docs &amp; more</a></li>`)).toHaveLength(3)
    expect(html).not.toMatch(/<a [^>]*>[^<]*(?:<(?!\/a>)[^<]*)*<a /)
  })

  const headings = (...texts: string[]): LoadedSite => ({
    ...withExtras,
    content: {
      ...withExtras.content,
      legal: { privacy: { extraBlocks: texts.map((text) => ({ type: 'heading', text })) } },
    },
  })
  const ids = (html: string): string[] =>
    [...html.matchAll(/<h2 id="([^"]+)" class="max-w-3xl/g)].map((m) => m[1] ?? '')

  it('moves an extra heading off an id a built-in heading has', () => {
    const html = page(headings('Changes'))
    expect(ids(html)).toEqual(['changes-2'])
    expect(html.split('id="changes"')).toHaveLength(2)
  })

  it('keeps counting up until an extra heading id is free', () => {
    expect(ids(page(headings('Foo', 'Foo 2', 'Foo')))).toEqual(['foo', 'foo-2', 'foo-3'])
  })

  it('renders nothing when there are none', () => {
    const html = page(NEUTRAL_SITE)
    expect(html).not.toContain('Extra privacy paragraph.')
    expect(html).not.toContain('{{')
  })
})

const PRIVACY_IDS = [
  'who-is-responsible',
  'people-who-sign-in',
  'members',
  'invites',
  'requests-to-join',
  'link-checks',
  'deleted-links-and-accounts',
  'blocked-accounts',
  'visitors',
  'google-analytics',
  'when-you-contact-us',
  'where-data-is-kept',
  'your-choices',
  'changes',
]
const tight = (html: string): string => html.replace(/>\s+/g, '>').replace(/\s+</g, '<')
const card = (title: string, text: string): string =>
  `<div class="mt-3 font-semibold">${title}</div><div class="text-base-content/70">${text}</div>`
const form = { contactForm: { siteKey: 'key' } }
const ga = { googleAnalyticsId: 'G-TEST1234' }

describe('privacy page', () => {
  const html = privacy()

  it('has one h1, the date and no placeholders', () => {
    expect(html.match(/<h1[ >]/g)).toHaveLength(1)
    expect(html).toContain('>Privacy</h1>')
    expect(html).toContain('Last updated 4 December 2026')
    expect(html).not.toContain('{{')
  })

  it('has the summary cards', () => {
    expect(tight(html)).toContain(
      card(
        'We keep',
        'Time, link, country, referrer domain and user-agent string of each click; what members give us to sign in.',
      ),
    )
    expect(tight(html)).toContain(
      card(
        'We never keep',
        'IP addresses in click logs, full referring addresses, query strings, or cookies on redirects.',
      ),
    )
    expect(tight(html)).toContain(
      card('For how long', 'Raw click logs 13 months, backups 35 days.'),
    )
  })

  it('names the operator and uses a mailto link without the contact form', () => {
    expect(html).toContain(
      'example.com is run by Example Operator. Contact: <a class="link" href="mailto:c@example.com">c@example.com</a>.',
    )
    expect(html).toContain(
      'request or invite, contact us: <a class="link" href="mailto:c@example.com">c@example.com</a>.',
    )
    expect(html).not.toContain('When you contact us')
    expect(html).not.toContain('reCAPTCHA')
  })

  it.each([
    ['GA off, form off', {}],
    ['GA on, form off', ga],
    ['GA off, form on', form],
    ['GA on, form on', { ...ga, ...form }],
  ])('lists the h2 ids in order in both tables of contents (%s)', (_name, more) => {
    const page = privacy(more)
    const ids = PRIVACY_IDS.filter(
      (id) =>
        (id !== 'google-analytics' || 'googleAnalyticsId' in more) &&
        (id !== 'when-you-contact-us' || 'contactForm' in more),
    )
    expect([...page.matchAll(/<h2 id="([^"]+)"/g)].map((m) => m[1])).toEqual(ids)
    const toc = [...page.matchAll(/<li><a href="#([^"]+)">/g)].map((m) => m[1])
    expect(toc).toEqual([...ids, ...ids])
    expect(page).toContain('<aside class="hidden md:block">')
    expect(page).toContain(
      '<details class="mt-6 rounded-xl border border-base-300 md:hidden" data-md="skip">',
    )
  })
})

describe('privacy page with the contact form on', () => {
  const html = privacy(form)

  it('has the contact section after the analytics policy', () => {
    const withGa = privacy({ ...form, ...ga })
    expect(withGa.indexOf('id="when-you-contact-us"')).toBeGreaterThan(
      withGa.indexOf('id="google-analytics"'),
    )
    expect(html).toContain('<h2 id="when-you-contact-us">When you contact us</h2>')
    expect(html).toContain(
      'we keep the topic, your name, your email address, your message and, for a harmful-link report, the short link.',
    )
    expect(html).toContain(
      'stay in the admin inbox for 90 days; backups may hold them for up to 35 days',
    )
    expect(html).toContain('We keep no IP address or browser details with them')
    expect(html).toContain('the reCAPTCHA score is stored as a number.')
    expect(html).toContain('Google reCAPTCHA Enterprise')
    expect(html).toContain('href="https://policies.google.com/privacy"')
    expect(html).toContain(">Google's Privacy <span")
  })

  it('adds contact messages to the retention card and drops the email address', () => {
    expect(tight(html)).toContain(
      card(
        'For how long',
        'Raw click logs 13 months, contact messages 90 days in the inbox, backups 35 days.',
      ),
    )
    expect(html).not.toContain('mailto:')
    expect(html).toContain('Contact: <a class="link" href="/contact">the contact form</a>.')
  })

  it('mentions the emailed copy only when emails are on', () => {
    const sentence = 'emailed to the operator so they can reply from their own mailbox.'
    expect(html).not.toContain(sentence)
    expect(privacy({ ...form, emailsEnabled: true })).toContain(sentence)
  })
})

describe('MCP sections in Terms and Privacy', () => {
  const mcp = { host: 'mcp.example.com', paused: false, callsPerDay: 20_000 }

  it('renders them only when published', () => {
    expect(terms(NEUTRAL_SITE, { mcp })).toContain('href="/mcp#fair-use"')
    expect(privacy({ mcp })).toContain('hashed')
  })

  it('renders nothing when unpublished', () => {
    for (const html of [terms(NEUTRAL_SITE), privacy()]) {
      expect(html).not.toContain('{{SECTION')
      expect(html).not.toContain('AI app')
      expect(html).not.toContain('href="/mcp')
    }
  })
})
