import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Me } from '../app/src/me.js'
import { navActive, renderShell } from '../app/src/shell.js'
import { asElement, FakeNode, installFakeDom } from './helpers/fake-dom.js'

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

const nav = (extra: Partial<Me>): string => {
  installFakeDom('#/')
  vi.stubGlobal('window', { addEventListener: () => undefined })
  Object.assign(FakeNode.prototype, { querySelectorAll: () => [] })
  const page = new FakeNode('div')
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

  it('stays active on its sub-pages', () => {
    expect(navActive('#/admin/messages/x', '#/admin/messages')).toBe(true)
  })
})
