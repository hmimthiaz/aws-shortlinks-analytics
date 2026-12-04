import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Me } from '../app/src/me.js'
import {
  appFooter,
  centredPage,
  navActive,
  renderShell,
  showUnreadMessages,
} from '../app/src/shell.js'
import { asElement, byTag, FakeNode, installFakeDom } from './helpers/fake-dom.js'

const apiMock = vi.hoisted(() => vi.fn())
vi.mock('../app/src/api.js', () => ({ api: apiMock }))

const me = (extra: Partial<Me>): Me => ({
  email: 'a@example.com',
  googleSub: '1',
  state: 'member',
  isAdmin: true,
  domain: 'example.com',
  contactEmail: 'c@example.com',
  requestReasonMaxChars: 500,
  requestsOpen: true,
  contactForm: true,
  ...extra,
})

let lastPage: FakeNode
const installedPage = (): FakeNode => lastPage

const nav = (extra: Partial<Me>): string => {
  installFakeDom('#/')
  vi.stubGlobal('window', { addEventListener: () => undefined })
  Object.assign(FakeNode.prototype, { querySelectorAll: () => [] })
  const page = new FakeNode('div')
  lastPage = page
  renderShell(asElement(page), me(extra))
  return page.textContent
}

describe('navActive', () => {
  it('marks My links for the list, deleted and link pages', () => {
    expect(navActive('', '#/')).toBe(true)
    expect(navActive('#/deleted', '#/')).toBe(true)
    expect(navActive('#/links/abc', '#/')).toBe(true)
  })

  it('marks a section for its sub-pages, ignoring the query', () => {
    expect(navActive('#/admin/members/1/invites', '#/admin/members')).toBe(true)
    expect(navActive('#/blocklist/drafts?q=x', '#/blocklist')).toBe(true)
  })

  it('does not mark My links for other pages', () => {
    expect(navActive('#/invites', '#/')).toBe(false)
  })
})

describe('appFooter', () => {
  afterEach(() => vi.unstubAllGlobals())
  const footer = (extra: Partial<Me>): FakeNode => {
    installFakeDom('#/')
    return appFooter(me(extra), 2026) as unknown as FakeNode
  }

  it('shows the year, domain and Contact · Privacy · Terms', () => {
    const f = footer({ contactForm: true })
    expect(f.textContent).toContain('© 2026 example.com')
    expect(byTag(f, 'a').map((a) => [a.textContent, a.attrs.href])).toEqual([
      ['Contact', 'https://example.com/contact'],
      ['Privacy', 'https://example.com/privacy'],
      ['Terms', 'https://example.com/terms'],
    ])
    expect(f.textContent).not.toMatch(/help|faq/i)
  })

  it('mails the contact address when the form is off', () => {
    expect(byTag(footer({ contactForm: false }), 'a')[0]?.attrs.href).toBe('mailto:c@example.com')
  })

  it('defaults to the current year', () => {
    installFakeDom('#/')
    const f = appFooter(me({})) as unknown as FakeNode
    expect(f.textContent).toContain(`© ${new Date().getFullYear()} `)
  })

  it('sits inside the content column, after the view slot', () => {
    nav({})
    const content = installedPage()
      .all()
      .find((n) => (n.attrs.class ?? '').split(' ').includes('drawer-content'))!
    const tags = content.children.map((n) => n.tag)
    expect(tags.slice(-2)).toEqual(['main', 'footer'])
    expect(content.attrs.class).toContain('content-top')
  })
})

describe('centredPage', () => {
  afterEach(() => vi.unstubAllGlobals())
  const open = (opts: Parameters<typeof centredPage>[1]): FakeNode => {
    installFakeDom('#/')
    Object.assign(globalThis.document, { title: 'example.com' })
    const page = new FakeNode('div')
    centredPage(asElement(page), opts)
    return page
  }
  const classOf = (root: FakeNode, name: string): FakeNode[] =>
    root.all().filter((n) => (n.attrs.class ?? '').split(' ').includes(name))

  it('shows a two-tone headline and the brand when signed out', () => {
    const page = open({ headline: { ink: 'Hello.', sunset: 'Hi.' } })
    const h1 = byTag(page, 'h1')[0]!
    expect(classOf(h1, 'ink-text')[0]?.textContent).toBe('Hello.')
    expect(classOf(h1, 'sunset-text')[0]?.textContent).toBe('Hi.')
    expect(classOf(page, 'brand-mark')).toHaveLength(1)
    expect(page.textContent).toContain('example.com')
    expect(byTag(page, 'a').map((a) => a.attrs.href)).toContain('https://example.com/privacy')
    expect(page.textContent).not.toContain('Sign out')
  })

  it('shows the email chip with Sign out when signed in, truncating long addresses', () => {
    const email = 'firstname.lastname.company@googlemail.com'
    const page = open({ me: me({ email, state: 'stranger' }), headline: { ink: 'Almost there.' } })
    const chip = classOf(page, 'who')[0]!
    const address = chip.all().find((n) => n.textContent === email)
    expect(address?.attrs.class).toContain('truncate')
    expect(byTag(chip, 'button')[0]?.textContent).toBe('Sign out')
    expect(classOf(page, 'brand-mark')).toHaveLength(0)
  })

  it('swaps the glow for grey on calm pages and shows the pill', () => {
    const page = open({ headline: { ink: 'No.' }, calm: true, pill: 'Note' })
    expect(classOf(page, 'calm')).toHaveLength(1)
    expect(classOf(page, 'pill')[0]?.textContent).toBe('Note')
    expect(classOf(page, 'sunset-text').some((n) => n.textContent === 'No.')).toBe(false)
  })
})

describe('brand', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows the logo mark in the sunset gradient', () => {
    nav({})
    const classes = installedPage()
      .all()
      .map((n) => n.attrs.class ?? '')
    expect(classes.some((c) => c.split(' ').includes('brand-mark'))).toBe(true)
  })
})

describe('Messages nav item', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sits between Requests and Members with the unread count', () => {
    const text = nav({ unreadMessages: 3 })
    expect(text.indexOf('Requests')).toBeLessThan(text.indexOf('Messages'))
    expect(text.indexOf('Messages')).toBeLessThan(text.indexOf('Members'))
    expect(text).toContain('Messages3')
  })

  it('caps the badge at 99+', () => {
    expect(nav({ unreadMessages: 100 })).toContain('Messages99+')
  })

  it('shows to the admin without a count, with no badge, and never to members', () => {
    expect(nav({})).toMatch(/Messages(?!\d)/)
    expect(nav({ unreadMessages: 0 })).toMatch(/Messages(?!\d)/)
    expect(nav({ isAdmin: false, unreadMessages: 3 })).not.toContain('Messages')
  })

  it('updates the badge and hides it at zero', () => {
    expect(nav({ unreadMessages: 3 })).toContain('Messages3')
    showUnreadMessages(2)
    const page = installedPage()
    expect(page.textContent).toContain('Messages2')
    showUnreadMessages(0)
    const badge = page.all().find((n) => n.attrs.class?.includes('badge-primary'))
    expect(badge?.hidden).toBe(true)
  })

  it('stays active on its sub-pages', () => {
    expect(navActive('#/admin/messages/x', '#/admin/messages')).toBe(true)
  })
})
