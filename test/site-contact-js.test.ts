import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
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

describe('contact.js on a page without the limit attributes', () => {
  type Listener = (event: unknown) => void

  function element(props: Record<string, unknown> = {}) {
    const listeners: Record<string, Listener[]> = {}
    const node = {
      value: '',
      textContent: '',
      disabled: true,
      classList: { add: () => undefined, remove: () => undefined },
      setAttribute: () => undefined,
      removeAttribute: () => undefined,
      appendChild: () => undefined,
      focus: () => undefined,
      closest: () => node,
      addEventListener: (type: string, listener: Listener) => {
        ;(listeners[type] ??= []).push(listener)
      },
      fire: (type: string, event: unknown) => {
        for (const listener of listeners[type] ?? []) listener(event)
      },
      ...props,
    }
    return node
  }

  // The form an older contact page serves: switches but no limits or messages.
  function oldPage() {
    const button = element({ lastChild: { nodeValue: 'Send' } })
    const counter = element({ textContent: '0 / 2,000' })
    const harm = element({ value: 'harm' })
    const controls: Record<string, ReturnType<typeof element>> = {}
    for (const name of ['name', 'email', 'message', 'shortLink', 'hp_note']) {
      controls[name] = element({ parentElement: element() })
    }
    const selectors: Record<string, unknown> = {
      'button[type="submit"]': button,
      '[data-form-error]': element(),
      '[data-counter]': counter,
      'input[name="topic"]:checked': harm,
      'input[name="topic"]': harm,
    }
    const form = element({
      dataset: {
        endpoint: 'https://app.example.com/api/contact',
        siteKey: 'key',
        domain: 'example.com',
      },
      elements: { namedItem: (name: string) => controls[name] },
      querySelector: (selector: string) => selectors[selector] ?? null,
      querySelectorAll: () => [harm],
    })
    const ready = vi.fn()
    runInNewContext(source, {
      document: {
        getElementById: () => form,
        createElement: () => ({}),
        createTextNode: () => ({}),
        head: { appendChild: () => undefined },
      },
      window: { grecaptcha: { enterprise: { ready } } },
      crypto: { randomUUID: () => 'id-1' },
    })
    return { form, counter, controls, ready }
  }

  it('leaves the message counter alone', () => {
    const { counter, controls } = oldPage()
    controls.message!.fire('input', { target: { value: 'hello' } })
    expect(counter.textContent).toBe('0 / 2,000')
  })

  it('skips the browser checks and lets the server validate', () => {
    const { form, ready } = oldPage()
    form.fire('submit', { preventDefault: () => undefined })
    expect(ready).toHaveBeenCalledTimes(1)
  })
})
