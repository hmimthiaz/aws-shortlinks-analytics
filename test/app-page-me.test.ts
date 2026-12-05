process.env.TZ = 'America/Los_Angeles'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { memberSettings, parseMe, type Me } from '../app/src/me.js'
import { renderState, stateHeadline } from '../app/src/state-view.js'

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

function screen(overrides: Record<string, unknown>, inviteFailure?: string): FakeNode {
  const me = parseMe({ ...stranger, ...overrides }) as Me
  const view = new FakeNode('div')
  renderState(view as unknown as HTMLElement, me, () => {}, inviteFailure)
  return view
}

describe('parseMe', () => {
  it('reads the optional mcp block', () => {
    expect(
      parseMe({ ...stranger, mcp: { connectionsPerMember: 3, published: true } })?.mcp,
    ).toEqual({ connectionsPerMember: 3, published: true })
    expect(
      parseMe({ ...stranger, mcp: { connectionsPerMember: 'x', published: true } }),
    ).toBeUndefined()
  })

  it('reads a missing published as false and rejects a non-boolean one', () => {
    expect(parseMe({ ...stranger, mcp: { connectionsPerMember: 3 } })?.mcp).toEqual({
      connectionsPerMember: 3,
      published: false,
    })
    expect(
      parseMe({ ...stranger, mcp: { connectionsPerMember: 3, published: 'yes' } }),
    ).toBeUndefined()
  })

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

describe('stateHeadline', () => {
  const head = (overrides: Record<string, unknown>) =>
    stateHeadline(parseMe({ ...stranger, ...overrides }) as Me)

  it('names every screen, calm only for bad news', () => {
    const future = new Date(Date.now() + 86_400_000).toISOString()
    expect(head({})).toEqual({
      headline: { ink: 'Almost there.', sunset: 'Tell us about you.' },
      calm: false,
    })
    expect(head({ requestsOpen: false })).toEqual({
      headline: { ink: 'Members only,', sunset: 'for now.' },
      calm: false,
    })
    expect(head({ adminSetup: true })).toEqual({
      headline: { ink: 'One last', sunset: 'setup step.' },
      calm: false,
    })
    expect(head({ state: 'pending' })).toEqual({
      headline: { ink: 'Request sent.', sunset: 'Sit tight.' },
      calm: false,
    })
    expect(head({ state: 'rejected', retryAfter: future })).toEqual({
      headline: { ink: 'Not this time.' },
      calm: true,
    })
    expect(head({ state: 'blocked' })).toEqual({
      headline: { ink: 'Your account is blocked.' },
      calm: true,
    })
    expect(head({ state: 'deleted', restoreUntil: future })).toEqual({
      headline: { ink: 'Changed your mind?', sunset: "It's not too late." },
      calm: false,
    })
    expect(head({ state: 'deleted' })).toEqual({
      headline: { ink: 'This account is closed.' },
      calm: true,
    })
  })
})

describe('renderState', () => {
  it('asks a stranger to tell us about themselves when requests are open', () => {
    const view = screen({})
    expect(view.textContent).toContain(
      'example.com is members only. Ask a member for an invite, or send the admin a short note below.',
    )
    expect(view.textContent).toContain(
      "A line or two is plenty: who you are and what you'll link to.",
    )
    expect(view.textContent).toContain('Why do you want to join?')
    expect(view.find('textarea')?.attrs.maxlength).toBe('500')
  })

  it('explains a refused invite once, then offers the request form', () => {
    const view = screen({}, 'This invite has expired.')
    const alert = view.children[0]!
    expect(alert.attrs.role).toBe('alert')
    expect(alert.textContent).toBe("That invite didn't work. This invite has expired.")
    expect(view.textContent).toContain(
      'Ask the person who invited you to send a new one, or ask to join below.',
    )
    expect(view.textContent).not.toContain('send the admin a short note below')
    expect(view.textContent.match(/below/g)).toHaveLength(1)
    expect(view.find('textarea')).toBeDefined()
  })

  it('says members only, for now, when requests are closed', () => {
    const view = screen({ requestsOpen: false })
    expect(view.find('textarea')).toBeUndefined()
    expect(view.textContent).toContain(
      "example.com isn't taking new requests right now. If you know a member, ask them to invite you.",
    )
    const back = view.find('a')
    expect([back?.textContent, back?.attrs.href]).toEqual([
      'Back to example.com',
      'https://example.com/',
    ])
  })

  it('keeps the admin setup note only with adminSetup', () => {
    const text = screen({ adminSetup: true }).textContent
    expect(text).toContain(
      'Your Google account ID is 999. Add it to deploy.json as adminGoogleSub and deploy again.',
    )
    expect(screen({}).textContent).not.toContain('Your Google account ID')
  })

  it('shows the three steps on pending', () => {
    const text = screen({ state: 'pending' }).textContent
    for (const step of ['Signed in', 'Asked to join', 'Admin review']) expect(text).toContain(step)
    expect(text).toContain(
      "A real person reads every request, so it can take a little while. Come back any time: once you're approved, this page takes you straight in.",
    )
  })

  it('gives the retry date in words on rejected, never earlier than the server allows', () => {
    const at = (retryAfter: Date): string =>
      screen({ state: 'rejected', retryAfter: retryAfter.toISOString() }).textContent
    expect(at(new Date(2027, 0, 3))).toContain(
      "Your request wasn't approved. You're welcome to ask again from 3 January 2027.",
    )
    expect(at(new Date(2027, 0, 2, 10))).toContain('ask again from 3 January 2027.')
    expect(at(new Date(2027, 0, 2, 20))).toContain('ask again from 3 January 2027.')
    expect(
      screen({ state: 'rejected', retryAfter: new Date(2027, 0, 3).toISOString() }).find('a')?.attrs
        .href,
    ).toBe('https://example.com/')
  })

  it('links a blocked account to the contact form when it is on', () => {
    const view = screen({ state: 'blocked', contactForm: true })
    expect(view.textContent).toContain(
      "You can't use example.com right now. If you think this is a mistake, let us know and we'll take a look.",
    )
    const link = view.find('a')
    expect([link?.textContent, link?.attrs.href]).toEqual([
      'Contact us',
      'https://example.com/contact',
    ])
  })

  it('mails the contact address for a blocked account when the form is off', () => {
    const view = screen({ state: 'blocked', contactForm: false })
    expect(view.find('a')?.attrs.href).toBe('mailto:c@example.com')
  })

  it('offers restore until the last full day before the deadline', () => {
    const view = screen({ state: 'deleted', restoreUntil: new Date(2999, 0, 2, 20).toISOString() })
    expect(view.textContent).toContain(
      'Your account is deleted, but you can bring it back until 1 January 2999. Restore it and your links work again.',
    )
    const midnight = screen({ state: 'deleted', restoreUntil: new Date(2999, 0, 2).toISOString() })
    expect(midnight.textContent).toContain('bring it back until 1 January 2999.')
    expect(view.find('button')?.textContent).toBe('Restore my account')
  })

  it('closes an account with a past or missing restore date', () => {
    for (const restoreUntil of ['2000-01-01T00:00:00Z', undefined]) {
      const view = screen({ state: 'deleted', restoreUntil })
      expect(view.textContent).toContain("It was deleted and can't be restored.")
      expect(view.find('button')).toBeUndefined()
      expect(view.find('a')?.textContent).toBe('Back to example.com')
    }
  })
})
