import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE } from '../config/site-load.js'
import { renderSite, SITE_DIR } from '../lib/site-bucket.js'

const source = readFileSync(join(SITE_DIR, 'assets/contact.js'), 'utf8')

const rendered =
  renderSite(SITE_DIR, {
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
    contactForm: { siteKey: 'key' },
  }).get('assets/contact.js') ?? ''

describe('contact.js', () => {
  it('is published unchanged and has no unsafe DOM or code calls', () => {
    expect(rendered).toBe(source)
    for (const banned of ['innerHTML', 'eval(', 'document.write']) {
      expect(rendered).not.toContain(banned)
    }
  })

  it('sends the signed body without credentials', () => {
    expect(source).toContain("credentials: 'omit'")
    expect(source).toContain("mode: 'cors'")
    expect(source).toContain("'x-amz-content-sha256'")
    expect(source).toContain("crypto.subtle.digest('SHA-256'")
    expect(source).toContain('new TextEncoder().encode(text)')
  })

  it('gets a reCAPTCHA Enterprise token for the contact action', () => {
    expect(source).toContain('recaptcha/enterprise.js?render=')
    expect(source).toContain('encodeURIComponent(siteKey)')
    expect(source).toContain("action: 'contact'")
  })

  it('makes one submission id per payload', () => {
    expect(source.match(/randomUUID\(/g)).toHaveLength(1)
    expect(source).toContain('randomUUID()')
    expect(source).toContain('idPayload')
  })

  it('accepts the short link domain in any case, as the server does', () => {
    expect(source).toMatch(/'\/\[A-Za-z0-9_-\]\+\$',\s*'i',\s*\)/)
  })

  it('asks for the short link on the topics the form lists, falling back to harm', () => {
    expect(source).toContain("(form.dataset.linkTopics || 'harm').split(' ')")
    expect(source).not.toContain("values.topic === 'harm'")
    expect(source.match(/LINK_TOPICS\.indexOf\(values\.topic\) !== -1/g)).toHaveLength(3)
  })

  it('focuses the first invalid field in page order', () => {
    expect(source).toContain("var FIELDS = ['topic', 'shortLink', 'name', 'email', 'message']")
  })

  it('enables Send only after the submit handler is attached', () => {
    const attached = source.indexOf("form.addEventListener('submit'")
    expect(attached).toBeGreaterThan(-1)
    expect(source.lastIndexOf('button.disabled = false')).toBeGreaterThan(attached)
  })

  it('retries an in-progress submission', () => {
    expect(source).toContain('409')
    expect(source).toContain("'in_progress'")
  })

  it('reads the shared limits and messages from the form, not its own copies', () => {
    for (const read of [
      'form.dataset.nameMax',
      'form.dataset.emailMax',
      'form.dataset.messageMin',
      'form.dataset.messageMax',
      'form.dataset.errorTopic',
      'form.dataset.errorName',
      'form.dataset.errorEmail',
      'form.dataset.errorMessage',
    ]) {
      expect(source).toContain(read)
    }
    for (const copy of ['Choose a topic.', 'Enter your name', '2,000', '254', '100']) {
      expect(source).not.toContain(copy)
    }
  })

  it('uses its own messages verbatim', () => {
    for (const message of [
      "'Enter a short link on ' + domain + ', like ' + domain + '/k7f2qax.'",
      `"We couldn't send that. Please try again."`,
      'Messages are paused, try again later.',
      ' You can also email ',
    ]) {
      expect(source).toContain(message)
    }
  })
})
