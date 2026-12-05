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

const { renderAccount } = await import('../app/src/account-view.js')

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
    email: 'sam@example.com',
    name: 'Sam',
    googleSub: 'sub-1',
    state: 'member',
    isAdmin: false,
    domain: 'example.com',
    contactEmail: 'help@example.com',
    requestReasonMaxChars: 500,
    requestsOpen: true,
    contactForm: false,
    settings: SETTINGS,
    ...(mcp ? { mcp } : {}),
  }
}

let root: FakeNode
let body: FakeNode
const onSignedOut = vi.fn()
const render = (m: Me) =>
  renderAccount(asElement(root), { me: m, route: { name: 'account' }, onSignedOut })

const items = [
  {
    grantId: 'g1',
    clientName: 'Claude',
    clientDomain: 'claude.ai',
    createdAt: '2026-12-01T10:00:00Z',
    lastUsedAt: '2026-12-03T10:00:00Z',
  },
  {
    grantId: 'g2',
    clientName: 'Cursor',
    clientDomain: 'cursor.com',
    createdAt: '2026-12-02T10:00:00Z',
  },
]

beforeEach(() => {
  ;({ root, body } = installFakeDom('#/'))
  apiMock.mockReset()
  toastMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Connected apps', () => {
  it('is absent and makes no request when MCP is off', async () => {
    await render(me())
    expect(root.textContent).not.toContain('Connected apps')
    expect(apiMock).not.toHaveBeenCalled()
  })

  it('lists each app with a Disconnect button', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: { items } })
    await render(me({ connectionsPerMember: 5, published: true }))
    expect(root.textContent).toContain('Connected apps')
    expect(root.textContent).toContain('Claude')
    expect(root.textContent).toContain('Cursor')
    expect(root.textContent).toContain('Not used yet')
    expect(root.textContent).toContain('Up to 5 apps at once.')
    expect(byTag(root, 'button').filter((b) => b.textContent === 'Disconnect')).toHaveLength(2)
  })

  it('disconnects an app and removes its row', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: { items } })
    await render(me({ connectionsPerMember: 5, published: true }))
    button(root, 'Disconnect')?.fire('click')
    const dialog = byTag(body, 'dialog')[0] as FakeNode
    const confirm = byTag(dialog, 'button').find((b) => b.textContent === 'Disconnect')
    apiMock.mockResolvedValueOnce({ status: 200, body: {} })
    confirm?.fire('click')
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/account/apps/g1', { method: 'DELETE' })
    expect(root.textContent).not.toContain('claude.ai')
    expect(root.textContent).toContain('cursor.com')
    expect(toastMock).toHaveBeenCalledWith('Disconnected', 'success')
  })

  it('shows the empty state and the public page link', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: { items: [] } })
    await render(me({ connectionsPerMember: 5, published: true }))
    expect(root.textContent).toContain('No apps connected.')
    const link = byTag(root, 'a').find((a) => a.attrs.href === 'https://example.com/mcp')
    expect(link?.textContent).toBe('How to connect an AI app')
  })

  it('leaves the public page link out while unpublished', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: { items: [] } })
    await render(me({ connectionsPerMember: 5, published: false }))
    expect(byTag(root, 'a').find((a) => a.attrs.href === 'https://example.com/mcp')).toBeUndefined()
    expect(root.textContent).toContain('Up to 5 apps at once.')
  })
})
