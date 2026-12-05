import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderAccessDenied } from '../app/src/access-denied-view.js'
import { renderAdminLinks } from '../app/src/admin-links-view.js'
import { renderBlocklist } from '../app/src/blocklist-view.js'
import { renderInvites } from '../app/src/invites-view.js'
import { renderLinks } from '../app/src/links-view.js'
import type { Me } from '../app/src/me.js'
import { parseRoute } from '../app/src/route.js'
import { viewFor } from '../app/src/views.js'
import { asElement, byTag, FakeNode, installFakeDom } from './helpers/fake-dom.js'

vi.mock('../app/src/api.js', () => ({ api: vi.fn() }))

const me = (isAdmin: boolean): Me => ({
  email: 'a@example.com',
  googleSub: '1',
  state: 'member',
  isAdmin,
  domain: 'example.com',
  contactEmail: 'c@example.com',
  requestReasonMaxChars: 500,
  requestsOpen: true,
  contactForm: true,
})

const ADMIN_ONLY = [
  '#/admin/links',
  '#/admin/requests',
  '#/admin/requests/rejected',
  '#/admin/members',
  '#/admin/members/status/blocked',
  '#/admin/members/42',
  '#/admin/members/42/invites',
  '#/admin/members/42/apps',
  '#/admin/blocks',
  '#/admin/messages',
  '#/blocklist',
  '#/blocklist/drafts',
  '#/blocklist/removed',
]

afterEach(() => vi.unstubAllGlobals())

describe('viewFor', () => {
  it.each(ADMIN_ONLY)('shows Access denied to a member on %s', (hash) => {
    expect(viewFor(parseRoute(hash), me(false))).toBe(renderAccessDenied)
  })

  it.each(ADMIN_ONLY)('shows the real view to an admin on %s', (hash) => {
    expect(viewFor(parseRoute(hash), me(true))).not.toBe(renderAccessDenied)
  })

  it('gives an admin the matching view', () => {
    expect(viewFor(parseRoute('#/blocklist/drafts'), me(true))).toBe(renderBlocklist)
    expect(viewFor(parseRoute('#/admin/links'), me(true))).toBe(renderAdminLinks)
  })

  it('leaves member routes alone', () => {
    expect(viewFor(parseRoute('#/'), me(false))).toBe(renderLinks)
    expect(viewFor(parseRoute('#/deleted'), me(false))).toBe(renderLinks)
    expect(viewFor(parseRoute('#/invites'), me(false))).toBe(renderInvites)
  })
})

describe('renderAccessDenied', () => {
  it('says the page is for admins and links back to My links', async () => {
    installFakeDom('#/blocklist')
    const root = new FakeNode('div')
    await renderAccessDenied(asElement(root), {
      me: me(false),
      route: parseRoute('#/blocklist'),
      onSignedOut: () => undefined,
    })
    expect(byTag(root, 'h1')[0]?.textContent).toBe('Access denied')
    expect(root.textContent).toContain('Only an admin can open this page.')
    expect(byTag(root, 'a').map((a) => a.attrs.href)).toEqual(['#/'])
    expect(root.textContent).not.toContain('Add entry')
  })
})
