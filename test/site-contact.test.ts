import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE } from '../config/site-load.js'
import { renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'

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
    expect(html).toContain('<script src="/site/assets/contact.js" defer></script>')
  })

  it('uses real radios with only Question checked', () => {
    expect(html.match(/<input type="radio"/g)).toHaveLength(5)
    expect(html.match(/ checked /g)).toHaveLength(1)
    expect(html).toContain('value="question" checked')
  })

  it('has the honeypot, one h1 and no address', () => {
    expect(html).toContain('name="website" tabindex="-1" autocomplete="off" aria-hidden="true"')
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
