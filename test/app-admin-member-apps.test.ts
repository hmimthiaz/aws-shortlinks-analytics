import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Me } from '../app/src/me.js'
import {
  asElement,
  button,
  byTag,
  flush,
  installFakeDom,
  type FakeNode,
} from './helpers/fake-dom.js'

const apiMock = vi.hoisted(() => vi.fn())
const toastMock = vi.hoisted(() => vi.fn())
vi.mock('../app/src/api.js', () => ({ api: apiMock }))
vi.mock('../app/src/ui/toast.js', () => ({ toast: toastMock }))

const { renderAdminMember } = await import('../app/src/admin-member-view.js')

const SETTINGS = {
  timeZone: 'UTC',
  linksPerUserPerDay: 10,
  openInvitesPerMember: 3,
  inviteExpiryDays: 7,
  deletedLinkRecoveryDays: 30,
  deletedAccountRecoveryDays: 14,
  editCooldownHours: 1,
  recheckIntervalDays: 7,
  maxRedirectHops: 5,
  pendingRequestDays: 30,
  rejectionCooldownDays: 30,
}

function me(mcp?: Me['mcp']): Me {
  return {
    email: 'admin@example.com',
    name: 'Admin',
    googleSub: 'sub-0',
    state: 'member',
    isAdmin: true,
    domain: 'example.com',
    contactEmail: 'help@example.com',
    requestReasonMaxChars: 500,
    requestsOpen: true,
    contactForm: false,
    settings: SETTINGS,
    ...(mcp ? { mcp } : {}),
  }
}

const detail = {
  member: {
    googleSub: '42',
    email: 'sam@example.com',
    name: 'Sam',
    status: 'active',
    joinedAt: '2026-11-01T10:00:00Z',
    via: 'invite',
  },
  activity: {
    links: 2,
    links7d: 1,
    linksToday: 0,
    flaggedLinks: 0,
    invitesSent: 1,
    invites7d: 0,
    invitesWaiting: 0,
    invitesAccepted: 1,
  },
}

const items = [
  {
    grantId: 'g1',
    clientName: 'Claude',
    clientDomain: 'claude.ai',
    createdAt: '2026-12-01T10:00:00Z',
  },
]

let root: FakeNode
let body: FakeNode
const render = (m: Me, tab: 'links' | 'apps') =>
  renderAdminMember(asElement(root), {
    me: m,
    route: { name: 'adminMember', sub: '42', tab },
    onSignedOut: vi.fn(),
  })

const tabs = () => byTag(root, 'a').filter((a) => a.attrs.role === 'tab')

beforeEach(() => {
  ;({ root, body } = installFakeDom('#/admin/members/42/apps'))
  apiMock.mockReset()
  apiMock.mockResolvedValue({ status: 200, body: { items: [] } })
  toastMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('admin member Connected apps tab', () => {
  it('shows only Links and Invites sent when MCP is off', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: detail })
    await render(me(), 'links')
    expect(tabs().map((t) => t.attrs.href)).toHaveLength(2)
    expect(root.textContent).not.toContain('Connected apps')
  })

  it('adds a third tab when MCP is on', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: detail })
    await render(me({ connectionsPerMember: 5, published: true }), 'links')
    expect(tabs()).toHaveLength(3)
    expect(tabs()[2]?.attrs.href).toBe('#/admin/members/42/apps')
    expect(tabs()[2]?.textContent).toBe('Apps')
  })

  it('lists the member apps and disconnects one', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: detail })
    apiMock.mockResolvedValueOnce({ status: 200, body: { items } })
    await render(me({ connectionsPerMember: 5, published: true }), 'apps')
    expect(apiMock).toHaveBeenCalledWith('/api/admin/members/42/apps')
    expect(root.textContent).toContain('claude.ai')
    button(root, 'Disconnect')?.fire('click')
    const dialog = byTag(body, 'dialog')[0] as FakeNode
    apiMock.mockResolvedValueOnce({ status: 200, body: {} })
    byTag(dialog, 'button')
      .find((b) => b.textContent === 'Disconnect')
      ?.fire('click')
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/admin/members/42/apps/g1', { method: 'DELETE' })
    expect(root.textContent).not.toContain('claude.ai')
  })

  it('shows the empty state', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: detail })
    apiMock.mockResolvedValueOnce({ status: 200, body: { items: [] } })
    await render(me({ connectionsPerMember: 5, published: true }), 'apps')
    expect(root.textContent).toContain('No connected apps.')
  })
})
