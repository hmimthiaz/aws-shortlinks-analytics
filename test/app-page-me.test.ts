import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { memberSettings, parseMe, type Me } from '../app/src/me.js'
import { renderState } from '../app/src/state-view.js'

class FakeNode {
  children: FakeNode[] = []
  attrs: Record<string, string> = {}
  constructor(
    readonly tag: string,
    public own = '',
  ) {}
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value
  }
  append(...nodes: FakeNode[]): void {
    this.children.push(...nodes)
  }
  addEventListener(): void {}
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join('')
  }
  set textContent(value: string) {
    this.own = value
    this.children = []
  }
  find(tag: string): FakeNode | undefined {
    if (this.tag === tag) return this
    for (const c of this.children) {
      const found = c.find(tag)
      if (found) return found
    }
    return undefined
  }
}

const original = (globalThis as { document?: unknown }).document

beforeEach(() => {
  ;(globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => new FakeNode('#text', text),
  }
})

afterEach(() => {
  ;(globalThis as { document?: unknown }).document = original
})

const stranger = {
  email: 'a@example.com',
  googleSub: '999',
  state: 'stranger',
  isAdmin: false,
  domain: 'example.com',
  contactEmail: 'c@example.com',
  requestReasonMaxChars: 500,
  requestsOpen: true,
  contactForm: false,
  settings: {
    timeZone: 'Asia/Dubai',
    linksPerUserPerDay: 20,
    openInvitesPerMember: 5,
    inviteExpiryDays: 3,
    deletedLinkRecoveryDays: 7,
    deletedAccountRecoveryDays: 7,
    editCooldownHours: 24,
    recheckIntervalDays: 7,
    maxRedirectHops: 5,
    pendingRequestDays: 14,
    rejectionCooldownDays: 30,
  },
}

function screen(overrides: Record<string, unknown>): FakeNode {
  const me = parseMe({ ...stranger, ...overrides }) as Me
  const view = new FakeNode('div')
  renderState(view as unknown as HTMLElement, me, () => {})
  return view
}

describe('parseMe', () => {
  it('parses a full stranger body', () => {
    expect(parseMe(stranger)?.state).toBe('stranger')
  })

  it('keeps an optional name and picture, and rejects them when not text', () => {
    const named = parseMe({
      ...stranger,
      name: 'Ann Lee',
      picture: 'https://lh3.googleusercontent.com/a',
    })
    expect(named).toMatchObject({ name: 'Ann Lee', picture: 'https://lh3.googleusercontent.com/a' })
    expect(parseMe({ ...stranger, name: 7 })).toBeUndefined()
    expect(parseMe({ ...stranger, picture: {} })).toBeUndefined()
    expect(parseMe({ ...stranger, joinedAt: '2026-11-20T08:00:00.000Z' })).toMatchObject({
      joinedAt: '2026-11-20T08:00:00.000Z',
    })
    expect(parseMe({ ...stranger, joinedAt: 5 })).toBeUndefined()
  })

  it('takes settings as optional except for a member, and checks the optional counters', () => {
    const noSettings: Record<string, unknown> = { ...stranger }
    delete noSettings.settings
    const parsed = parseMe(noSettings)
    expect(parsed).toBeDefined()
    expect(parsed).not.toHaveProperty('settings')
    expect(memberSettings(parsed!).timeZone).toBe('UTC')
    expect(parseMe({ ...noSettings, state: 'member' })).toBeUndefined()
    expect(memberSettings(parseMe({ ...stranger, state: 'member' })!)).toEqual(stranger.settings)
    expect(
      parseMe({ ...stranger, settings: { ...stranger.settings, timeZone: 4 } }),
    ).toBeUndefined()
    expect(parseMe({ ...stranger, settings: null })).toBeUndefined()
    expect(parseMe({ ...stranger, linksToday: '3' })).toBeUndefined()
    expect(parseMe({ ...stranger, pendingRequests: 2 })?.pendingRequests).toBe(2)
  })

  it('rejects bad bodies', () => {
    const noDomain: Record<string, unknown> = { ...stranger }
    delete noDomain.domain
    const noOpen: Record<string, unknown> = { ...stranger }
    delete noOpen.requestsOpen
    expect(parseMe(noDomain)).toBeUndefined()
    expect(parseMe({ ...stranger, state: 'admin' })).toBeUndefined()
    expect(parseMe({ ...stranger, requestReasonMaxChars: '500' })).toBeUndefined()
    expect(parseMe(noOpen)).toBeUndefined()
  })

  it('reads contactForm as false when missing and rejects a non-boolean', () => {
    const noForm: Record<string, unknown> = { ...stranger }
    delete noForm.contactForm
    expect(parseMe(noForm)?.contactForm).toBe(false)
    expect(parseMe({ ...stranger, contactForm: true })?.contactForm).toBe(true)
    expect(parseMe({ ...stranger, contactForm: 'yes' })).toBeUndefined()
    expect(parseMe({ ...stranger, unreadMessages: 3 })?.unreadMessages).toBe(3)
    expect(parseMe({ ...stranger, unreadMessages: '3' })).toBeUndefined()
  })
})

describe('renderState', () => {
  it('shows the form when requests are open', () => {
    const view = screen({})
    expect(view.find('textarea')?.attrs.maxlength).toBe('500')
    expect(view.textContent).toContain('example.com is invite only')
  })

  it('shows no form when requests are closed', () => {
    const view = screen({ requestsOpen: false })
    expect(view.find('textarea')).toBeUndefined()
    expect(view.textContent).toContain('Requests are not open yet.')
  })

  it('links a blocked account to the contact form when it is on', () => {
    const view = screen({ state: 'blocked', contactForm: true })
    expect(view.textContent).toContain('Contact us through the contact form.')
    expect(view.textContent).not.toContain('c@example.com')
    expect(view.textContent).not.toContain('mailto:')
    expect(view.find('a')?.attrs.href).toBe('https://example.com/contact')
  })

  it('shows the contact email for a blocked account when the form is off', () => {
    const view = screen({ state: 'blocked', contactForm: false })
    expect(view.textContent).toContain('Contact c@example.com')
    expect(view.find('a')?.attrs.href).toBe('mailto:c@example.com')
  })

  it('shows the admin setup sentence only with adminSetup', () => {
    const sentence =
      'Your Google account ID is 999: add it to deploy.json as adminGoogleSub and deploy again.'
    expect(screen({ adminSetup: true }).textContent).toContain(sentence)
    expect(screen({}).textContent).not.toContain('Your Google account ID')
  })
})
