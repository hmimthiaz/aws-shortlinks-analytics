import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BRAND_ICON } from '../src/mail/brand-icon.js'
import { personEmail, type PersonEmail } from '../src/mail/html-email.js'
import type { RuntimeSettings } from '../src/shared/settings.js'
import { loadConfig } from '../config/load.js'
import { settingsFromConfig } from '../src/shared/settings.js'

const base = settingsFromConfig(loadConfig('test/fixtures/deploy.json'), { app: 'app.example.com' })
const withoutForm: RuntimeSettings = {
  ...base,
  domain: 'example.com',
  timeZone: 'UTC',
  contactEmail: 'c@example.com',
  appOrigin: 'https://app.example.com',
}
delete withoutForm.recaptcha
const withForm: RuntimeSettings = {
  ...withoutForm,
  recaptcha: { projectId: 'p', siteKey: 'k', minScore: 0.5, publishForm: true },
}

const email: PersonEmail = {
  preheader: 'Pre.',
  heading: 'Hi',
  paragraphs: [['Use ', { strong: 'b@gmail.com' }, '.']],
  button: { label: 'Go', href: 'https://app.example.com/#/x?a=1&b=2' },
  why: 'Because.',
}
const now = Date.parse('2026-06-01T00:00:00Z')

describe('BRAND_ICON', () => {
  it('is the site icon, byte for byte', () => {
    expect(
      Buffer.from(BRAND_ICON.bytes).equals(readFileSync('site/assets/brand/icon-192.png')),
    ).toBe(true)
    expect(BRAND_ICON).toMatchObject({
      contentId: 'brand-icon',
      fileName: 'icon.png',
      contentType: 'image/png',
    })
  })
})

describe('personEmail', () => {
  const out = personEmail(email, withoutForm, now)

  it('builds the HTML', () => {
    expect(out.html).toContain('src="cid:brand-icon"')
    expect(out.html).toContain('example<span')
    expect(out.html).toContain('.com</span>')
    expect(out.html).toContain(
      '<b><a href="mailto:b@gmail.com" style="color:#404040;text-decoration:none;">b@gmail.com</a></b>',
    )
    expect(out.html).toContain('href="https://app.example.com/#/x?a=1&amp;b=2"')
    expect(out.html).toContain('This email was sent by <b')
    expect(out.html).toContain('a members-only link shortener at')
    expect(out.html).toContain('Because.')
    expect(out.html).toContain('will never ask for your password')
    expect(out.html).toContain(
      '© 2026 <a href="https://example.com" style="color:#737373;text-decoration:none;">example.com</a>',
    )
    expect(out.html).toContain('href="https://example.com/privacy"')
    expect(out.html).toContain('href="https://example.com/terms"')
    expect(out.html).toContain('Pre.')
  })

  it('links addresses and the domain in the text colour so mail apps add no blue links', () => {
    const linked = personEmail(
      { ...email, heading: 'Welcome to example.com', why: 'Because a@b.co asked at example.com.' },
      withoutForm,
      now,
    )
    expect(linked.html).toContain(
      'Welcome to <a href="https://example.com" style="color:#0a0a0a;text-decoration:none;">example.com</a></h1>',
    )
    expect(linked.html).toContain(
      'Because <a href="mailto:a@b.co" style="color:#737373;text-decoration:none;">a@b.co</a> asked at <a href="https://example.com" style="color:#737373;text-decoration:none;">example.com</a>.',
    )
    expect(linked.html).toContain(
      '<a href="https://example.com" style="color:#0a0a0a;text-decoration:none;">example<span',
    )
    expect(linked.html).toContain('name="format-detection"')
    expect(linked.html).toContain('a[x-apple-data-detectors]')
    expect(linked.html).toContain('style="display:block;width:32px;height:32px;')
    expect(linked.text).toContain('Because a@b.co asked at example.com.')
  })

  it('leaves a URL or a longer domain that contains the domain alone', () => {
    const plain = personEmail(
      { ...email, why: 'See https://example.com/x, app.example.com and example.com.au.' },
      withoutForm,
      now,
    )
    expect(plain.html).toContain('See https://example.com/x, app.example.com and example.com.au.')
  })

  it('builds the plain text', () => {
    expect(out.text).toBe(
      [
        'Hi',
        '',
        'Use b@gmail.com.',
        '',
        'Go: https://app.example.com/#/x?a=1&b=2',
        '',
        '—',
        "This email was sent by example.com, a members-only link shortener at https://example.com, from an address that doesn't receive replies.",
        'Because.',
        "example.com will never ask for your password. If you weren't expecting this email, you can ignore it: nothing happens unless you use the link.",
        'Contact: mailto:c@example.com · Privacy: https://example.com/privacy · Terms: https://example.com/terms',
      ].join('\n'),
    )
  })

  it('attaches only the icon', () => {
    expect(out.images).toEqual([BRAND_ICON])
  })

  it('escapes every interpolated value', () => {
    const evil = personEmail(
      {
        ...email,
        heading: '<script>x</script>',
        paragraphs: [[{ strong: '"><img src=x>' }]],
      },
      withoutForm,
      now,
    )
    expect(evil.html).not.toContain('<script>')
    expect(evil.html).not.toContain('<img src=x>')
    expect(evil.html).toContain('&lt;script&gt;x&lt;/script&gt;')
    expect(evil.html).toContain('<b>&quot;&gt;&lt;img src=x&gt;</b>')
  })

  it('follows the preheader with invisible filler inside the hidden div', () => {
    const { html } = personEmail(email, withoutForm, now)
    const filler = '&#847;&zwnj;&nbsp;'.repeat(40)
    expect(html).toContain(`color:transparent;">Pre.${filler}</div>`)
  })

  it('escapes the preheader, why, button label and href', () => {
    const evil = personEmail(
      {
        preheader: '<i>pre</i>',
        heading: 'Hi',
        paragraphs: [['x']],
        button: { label: '<u>go</u>', href: 'https://app.example.com/"><b>x' },
        why: '<em>why</em>',
      },
      withoutForm,
      now,
    )
    expect(evil.html).toContain('&lt;i&gt;pre&lt;/i&gt;')
    expect(evil.html).toContain('&lt;em&gt;why&lt;/em&gt;')
    expect(evil.html).toContain('&lt;u&gt;go&lt;/u&gt;')
    expect(evil.html).toContain('href="https://app.example.com/&quot;&gt;&lt;b&gt;x"')
    for (const raw of ['<i>', '<em>', '<u>', '"><b>']) expect(evil.html).not.toContain(raw)
  })

  it('links Contact to the form when it is published, else to mailto', () => {
    const form = personEmail(email, withForm, now)
    expect(form.html).toContain('href="https://example.com/contact"')
    expect(form.text).toContain('Contact: https://example.com/contact · Privacy')
    expect(out.html).toContain('href="mailto:c@example.com"')
  })

  it('takes the year from the clock in the configured zone', () => {
    const late = Date.parse('2026-12-31T21:00:00Z')
    const dubai = personEmail(email, { ...withoutForm, timeZone: 'Asia/Dubai' }, late)
    expect(dubai.html).toContain(
      '© 2027 <a href="https://example.com" style="color:#737373;text-decoration:none;">example.com</a>',
    )
    expect(personEmail(email, withoutForm, late).html).toContain('© 2026')
  })
})
