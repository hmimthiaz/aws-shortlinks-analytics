import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Me } from '../app/src/me.js'
import { navActive, refreshMessagesBadge, renderShell } from '../app/src/shell.js'
import { asElement, FakeNode, installFakeDom } from './helpers/fake-dom.js'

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

  it('updates the badge from /api/me and hides it at zero', async () => {
    expect(nav({ unreadMessages: 3 })).toContain('Messages3')
    apiMock.mockResolvedValueOnce({ status: 200, body: { unreadMessages: 2 } })
    await refreshMessagesBadge()
    const page = installedPage()
    expect(page.textContent).toContain('Messages2')
    apiMock.mockResolvedValueOnce({ status: 200, body: { unreadMessages: 0 } })
    await refreshMessagesBadge()
    const badge = page.all().find((n) => n.attrs.class?.includes('badge-primary'))
    expect(badge?.hidden).toBe(true)
  })

  it('keeps the badge when /api/me fails', async () => {
    expect(nav({ unreadMessages: 3 })).toContain('Messages3')
    apiMock.mockResolvedValueOnce({ status: 500, body: null })
    await refreshMessagesBadge()
    expect(installedPage().textContent).toContain('Messages3')
  })

  it('stays active on its sub-pages', () => {
    expect(navActive('#/admin/messages/x', '#/admin/messages')).toBe(true)
  })
})
