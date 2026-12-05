import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE } from '../config/site-load.js'
import { renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'
import { escapeHtml } from '../lib/site/html.js'
import {
  CONTACT_ERRORS,
  CONTACT_LIMITS,
  CONTACT_TOPIC_LABELS,
  CONTACT_TOPICS,
} from '../src/shared/contact.js'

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
  invitesEnabled: true,
  emailsEnabled: false,
  passUtmTags: true,
  site: NEUTRAL_SITE,
  year: 2026,
  ...more,
})

const page = (more: Partial<SiteValues> = {}): string =>
  renderSite(SITE_DIR, values(more)).get('contact.html') ?? ''

const on = { contactForm: { siteKey: 'key"<1>' } }

describe('contact page with the form on', () => {
  const html = page(on)

  it('renders the form with escaped config attributes', () => {
    expect(html).toContain('<form id="contact-form" class="space-y-5" method="post" novalidate')
    expect(html).toContain('data-endpoint="https://app.example.com/api/contact"')
    expect(html).toContain('data-site-key="key&quot;&lt;1&gt;"')
    expect(html).toContain('data-domain="example.com"')
    expect(html).toContain('data-link-topics="harm misuse"')
    expect(html).toContain('<script src="/site/assets/contact.js" defer></script>')
  })

  it('takes its limits and messages from the shared contact rules', () => {
    const { nameMax, emailMax, messageMin, messageMax } = CONTACT_LIMITS
    expect(html).toContain(`id="name" name="name" class="input w-full" maxlength="${nameMax}"`)
    expect(html).toContain(`type="email" class="input w-full" maxlength="${emailMax}"`)
    expect(html).toContain(`class="textarea h-36 w-full" maxlength="${messageMax}"`)
    expect(html).toContain(`data-counter>0 / ${messageMax.toLocaleString('en-US')}</span>`)
    for (const [name, value] of Object.entries({ nameMax, emailMax, messageMin, messageMax })) {
      const attribute = name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
      expect(html).toContain(` data-${attribute}="${value}"`)
    }
    for (const [field, message] of Object.entries(CONTACT_ERRORS)) {
      expect(html).toContain(` data-error-${field}="${escapeHtml(message)}"`)
    }
    for (const topic of CONTACT_TOPICS) {
      expect(html).toContain(`value="${topic}"`)
      expect(html).toContain(`>${CONTACT_TOPIC_LABELS[topic]}</span>`)
    }
  })

  it('offers the Offensive or fake name topic as a radio', () => {
    expect(html).toContain('<input type="radio" name="topic" value="misuse" />')
    expect(html).toContain('>Offensive or fake name</span>')
  })

  it('uses real radios with only Question checked', () => {
    expect(html.match(/<input type="radio"/g)).toHaveLength(6)
    expect(html.match(/ checked /g)).toHaveLength(1)
    expect(html).toContain('value="question" checked')
  })

  it('has the honeypot, one h1 and no address', () => {
    expect(html).toContain('name="hp_note" tabindex="-1" autocomplete="off" aria-hidden="true"')
    expect(html.match(/<h1[ >]/g)).toHaveLength(1)
    expect(html).not.toContain('c@example.com')
    expect(html).toContain('Messages are kept for')
  })

  it('renders Send disabled so nothing submits without contact.js', () => {
    expect(html).toContain('<button type="submit" class="btn btn-primary px-6" disabled>')
    expect(html).toContain('Sending a message needs JavaScript.')
  })

  it('puts the notice before the Send button', () => {
    expect(html.indexOf('protected by reCAPTCHA')).toBeGreaterThan(-1)
    expect(html.indexOf('protected by reCAPTCHA')).toBeLessThan(html.indexOf('Send message'))
  })

  it('loads clean', () => {
    expect(html).not.toMatch(/<input[^>]*\svalue="[^"]*"[^>]*class="input/)
    expect(html).not.toContain('has-error')
  })

  it('hides the Joining radio when invites are off', () => {
    expect(html).toContain('value="invite"')
    expect(page({ ...on, invitesEnabled: false })).not.toContain('value="invite"')
  })
})

describe('contact page with the form off', () => {
  const html = page()

  it('shows the address and no form, script or notice', () => {
    expect(html).toContain('href="mailto:c@example.com"')
    expect(html).not.toContain('contact.js')
    expect(html).not.toContain('reCAPTCHA')
    expect(html).not.toContain('<form')
    expect(html.match(/<h1[ >]/g)).toHaveLength(1)
  })
})
