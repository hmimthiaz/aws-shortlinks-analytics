import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Me } from '../app/src/me.js'
import type { Route } from '../app/src/route.js'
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
const { renderAdminMembers } = await import('../app/src/admin-members-view.js')
const { renderInvites } = await import('../app/src/invites-view.js')
const { renderNewLink } = await import('../app/src/link-form-view.js')
const { renderLinks } = await import('../app/src/links-view.js')
const { renderStats } = await import('../app/src/stats-view.js')
const { inviteTitle } = await import('../app/src/ui/rows.js')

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

function me(isAdmin = false): Me {
  return {
    email: 'sam@example.com',
    name: 'Sam',
    googleSub: 'sub-1',
    state: 'member',
    isAdmin,
    domain: 'example.com',
    contactEmail: 'help@example.com',
    requestReasonMaxChars: 500,
    requestsOpen: true,
    contactForm: false,
    settings: SETTINGS,
  }
}

let root: FakeNode
let body: FakeNode
const onSignedOut = vi.fn()
const ctx = (route: Route, isAdmin = false) => ({ me: me(isAdmin), route, onSignedOut })

beforeEach(() => {
  ;({ root, body } = installFakeDom('#/'))
  apiMock.mockReset()
  toastMock.mockReset()
  onSignedOut.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const text = (node: FakeNode) => node.textContent

describe('renderNewLink', () => {
  async function open(isAdmin: boolean) {
    await renderNewLink(asElement(root), ctx({ name: 'new' }, isAdmin))
    const [dest, code] = byTag(root, 'input') as [FakeNode, FakeNode]
    return { dest, code }
  }

  it('shows the custom code field to a member and sends the code as typed', async () => {
    const { dest, code } = await open(false)
    expect(text(root)).toContain('Custom code')
    dest.value = 'https://example.org'
    code.value = 'My-Name'
    code.fire('input')
    expect(code.value).toBe('My-Name')
    expect(text(root)).toContain('my-name')
    apiMock.mockResolvedValueOnce({ status: 201, body: { link: { code: 'my-name' } } })
    byTag(root, 'form')[0]?.fire('submit')
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/links', {
      method: 'POST',
      body: { destination: 'https://example.org', code: 'My-Name' },
    })
  })

  it('shows the server refusal on the code field', async () => {
    const { dest, code } = await open(false)
    dest.value = 'https://example.org'
    code.value = 'something'
    apiMock.mockResolvedValueOnce({
      status: 400,
      body: { error: 'code_unavailable', message: "This code isn't available." },
    })
    byTag(root, 'form')[0]?.fire('submit')
    await flush()
    expect(text(root)).toContain("This code isn't available.")
    expect(text(root)).not.toContain('Something went wrong')
  })
})

describe('renderAccount', () => {
  it('tells the admin the account is set in config', async () => {
    await renderAccount(asElement(root), ctx({ name: 'account' }, true))
    expect(text(root)).toContain('Signed in with Google · Admin')
    expect(text(root)).toContain('set in the deployment config')
    expect(button(root, 'Delete my account')).toBeUndefined()
  })

  it('shows when a member joined, and nothing without a date', async () => {
    const joined = ctx({ name: 'account' })
    joined.me.joinedAt = '2026-11-20T08:00:00.000Z'
    await renderAccount(asElement(root), joined)
    expect(text(root)).toContain('Member since 20 Nov 2026')
    await renderAccount(asElement(root), ctx({ name: 'account' }))
    expect(text(root)).not.toContain('Member since')
  })

  it('deletes a member account after typing the word', async () => {
    await renderAccount(asElement(root), ctx({ name: 'account' }))
    expect(text(root)).toContain('sam@example.com')
    expect(text(root)).toContain('You have 14 days')
    button(root, 'Delete my account')?.fire('click')
    const dialog = byTag(body, 'dialog')[0]
    expect(dialog?.open).toBe(true)
    const confirm = byTag(dialog as FakeNode, 'button').find(
      (b) => b.textContent === 'Delete my account',
    )
    const input = byTag(dialog as FakeNode, 'input')[0] as FakeNode
    input.value = 'delete'
    input.fire('input')
    apiMock.mockResolvedValueOnce({ status: 500, body: { error: 'unavailable' } })
    confirm?.fire('click')
    await flush()
    expect(onSignedOut).not.toHaveBeenCalled()
    apiMock.mockResolvedValueOnce({ status: 200, body: {} })
    confirm?.fire('click')
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/account', { method: 'DELETE' })
    expect(onSignedOut).toHaveBeenCalled()
  })
})

const page = (items: unknown[], nextCursor?: string) => ({
  status: 200,
  body: { items, nextCursor },
})

describe('renderLinks', () => {
  it('lists active links and copies a short URL from the menu', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    apiMock.mockResolvedValueOnce(
      page([{ code: 'abc', status: 'active', createdAt: '2026-12-01T10:00:00Z', clicks: 2 }]),
    )
    await renderLinks(asElement(root), ctx({ name: 'list' }))
    await flush()
    expect(text(root)).toContain('My links')
    expect(text(root)).toContain('example.com/abc')
    button(root, 'Copy short URL')?.fire('click')
    await flush()
    expect(writeText).toHaveBeenCalledWith('https://example.com/abc')
    expect(toastMock).toHaveBeenCalledWith('Copied')
  })

  it('shows active and deleted counts on the tabs', async () => {
    apiMock.mockResolvedValueOnce({
      status: 200,
      body: { items: [], nextCursor: null, counts: { active: 12, deleted: 3 } },
    })
    await renderLinks(asElement(root), ctx({ name: 'list' }))
    await flush()
    const tabs = byTag(root, 'a').filter((a) => ['#/', '#/deleted'].includes(String(a.attrs.href)))
    expect(tabs.map((a) => text(a))).toEqual(['Active12', 'Deleted3'])
  })

  it('reports a failed copy and shows the empty state', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('no')) } })
    apiMock.mockResolvedValueOnce(
      page([{ code: 'abc', status: 'active', createdAt: '2026-12-01T10:00:00Z' }]),
    )
    await renderLinks(asElement(root), ctx({ name: 'list' }))
    await flush()
    button(root, 'Copy short URL')?.fire('click')
    await flush()
    expect(toastMock).toHaveBeenCalledWith("Couldn't copy. Select the text instead.", 'error')

    apiMock.mockResolvedValueOnce(page([]))
    await renderLinks(asElement(root), ctx({ name: 'list' }))
    await flush()
    expect(text(root)).toContain('No links yet')
  })

  it('restores a deleted link and handles failures', async () => {
    const deleted = {
      code: 'old',
      status: 'active',
      createdAt: '2026-11-01T10:00:00Z',
      destination: 'https://example.com',
      restoreUntil: '2026-12-20T00:00:00Z',
    }
    apiMock.mockResolvedValueOnce(page([deleted]))
    await renderLinks(asElement(root), ctx({ name: 'deleted' }))
    await flush()
    expect(apiMock.mock.calls[0]?.[0]).toContain('deleted=1')
    expect(text(root)).toContain('Restore until 20 Dec 2026')

    apiMock.mockResolvedValueOnce({ status: 409, body: { error: 'code_taken' } })
    button(root, 'Restore')?.fire('click')
    await flush()
    expect(toastMock).toHaveBeenCalledWith(expect.any(String), 'error')

    apiMock.mockResolvedValueOnce({ status: 401, body: {} })
    button(root, 'Restore')?.fire('click')
    await flush()
    expect(onSignedOut).toHaveBeenCalled()

    apiMock.mockResolvedValueOnce({ status: 200, body: {} })
    apiMock.mockResolvedValueOnce(page([]))
    button(root, 'Restore')?.fire('click')
    await flush()
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/links/old/restore', { method: 'POST' })
    expect(toastMock).toHaveBeenCalledWith('Link restored. It works again within 60 seconds.')
    expect(text(root)).toContain('Nothing deleted')
  })

  it('offers no restore for a link an admin removed, except to the admin', async () => {
    const removed = {
      code: 'gone',
      status: 'disabled',
      createdAt: '2026-11-01T10:00:00Z',
      destination: 'https://example.com',
      restoreUntil: '2026-12-20T00:00:00Z',
      deletedBy: 'admin',
    }
    apiMock.mockResolvedValueOnce(page([removed]))
    await renderLinks(asElement(root), ctx({ name: 'deleted' }))
    await flush()
    expect(text(root)).toContain('Removed by an admin')
    expect(button(root, 'Restore')).toBeUndefined()

    apiMock.mockResolvedValueOnce(page([removed]))
    await renderLinks(asElement(root), ctx({ name: 'deleted' }, true))
    await flush()
    expect(text(root)).toContain('Restore until 20 Dec 2026')
    expect(button(root, 'Restore')).toBeDefined()
  })
})

const invite = (state: string, extra: Record<string, unknown> = {}) => ({
  email: `${state}@example.com`,
  state,
  sentAt: '2026-11-20T10:00:00Z',
  expiresAt: '2026-11-27T10:00:00Z',
  ...extra,
})

describe('renderAdminMembers', () => {
  it('filters by invite, request or admin, and no longer by migration', async () => {
    apiMock.mockResolvedValueOnce(page([]))
    await renderAdminMembers(asElement(root), ctx({ name: 'adminMembers', status: 'active' }, true))
    await flush()
    const values = byTag(root, 'option').map((o) => String(o.attrs.value))
    expect(values).toEqual(['', 'invite', 'request', 'admin'])
    expect(text(root)).not.toContain('Migrated')
  })

  it("links the admin's own row to Account and every other row to its member page", async () => {
    const member = (googleSub: string, email: string) => ({
      googleSub,
      email,
      joinedAt: '2026-11-20T08:00:00.000Z',
      via: 'admin',
    })
    apiMock.mockResolvedValueOnce(
      page([member('sub-1', 'sam@example.com'), member('sub-2', 'ann@example.com')]),
    )
    await renderAdminMembers(asElement(root), ctx({ name: 'adminMembers', status: 'active' }, true))
    await flush()
    const hrefs = (email: string) =>
      byTag(root, 'a')
        .filter((a) => a.textContent === email || a.attrs['aria-label'] === `Open ${email}`)
        .map((a) => a.attrs.href)
    expect(hrefs('sam@example.com')).toEqual(['#/account', '#/account'])
    expect(hrefs('ann@example.com')).toEqual(['#/admin/members/sub-2', '#/admin/members/sub-2'])
  })
})

describe('inviteTitle', () => {
  const base = { inviteId: 'i', sentAt: '', expiresAt: '' }
  it('names who joined, by name then email', () => {
    const accepted = { ...base, state: 'accepted', acceptedBy: '1' }
    expect(
      inviteTitle({ ...accepted, acceptedByProfile: { email: 'a@x.test', name: 'Ann' } }),
    ).toBe('Ann')
    expect(inviteTitle({ ...accepted, acceptedByProfile: { email: 'a@x.test' } })).toBe('a@x.test')
    expect(inviteTitle(accepted)).toBe('Invite accepted')
  })
  it('names who joined from the member route, which sends only a name', () => {
    const accepted = { ...base, state: 'accepted', acceptedBy: '1' }
    expect(inviteTitle({ ...accepted, acceptedByProfile: { name: 'Ann' } })).toBe('Ann')
    expect(inviteTitle({ ...accepted, acceptedByProfile: {} })).toBe('Invite accepted')
    expect(inviteTitle({ ...base, state: 'accepted' })).toBe('Invite accepted')
  })
  it('uses the invited address until someone joins', () => {
    expect(inviteTitle({ ...base, state: 'open', email: 'b@x.test' })).toBe('b@x.test')
    expect(inviteTitle({ ...base, state: 'open' })).toBe('—')
  })
})

describe('renderInvites', () => {
  it('shows quota, rows and loads more', async () => {
    apiMock.mockResolvedValueOnce({
      status: 200,
      body: {
        items: [invite('open'), invite('expired'), invite('accepted')],
        nextCursor: 'c1',
        invites: { pending: 1, available: 2 },
        invitesOpen: true,
      },
    })
    await renderInvites(asElement(root), ctx({ name: 'invites' }))
    expect(text(root)).toContain('Available2of 3 open invites')
    expect(text(root)).toContain('expires 27 Nov 2026')
    expect(text(root)).toContain('expired 27 Nov 2026')
    expect(text(root)).toContain('Invite accepted')
    apiMock.mockResolvedValueOnce({
      status: 200,
      body: { items: [invite('open')], nextCursor: null, invites: null, invitesOpen: true },
    })
    button(root, 'Load more')?.fire('click')
    await flush()
    expect(apiMock).toHaveBeenLastCalledWith('/api/invites?cursor=c1')
    expect(button(root, 'Load more')?.attrs.class).toContain('hidden')
  })

  it('titles an accepted invite by who joined and links it for the admin', async () => {
    apiMock.mockResolvedValueOnce({
      status: 200,
      body: {
        items: [
          invite('accepted', {
            acceptedBy: '123456789012345678901',
            acceptedByProfile: { name: 'Ann Lee' },
          }),
          invite('accepted', { acceptedBy: '222' }),
        ],
        nextCursor: null,
        invites: null,
        invitesOpen: true,
      },
    })
    await renderInvites(asElement(root), ctx({ name: 'invites' }, true))
    expect(text(root)).toContain('Ann Lee')
    expect(text(root)).toContain('Invite accepted')
    expect(text(root)).toContain('joined as 222')
    expect(text(root)).not.toContain('@')
    const link = byTag(root, 'a').find((a) => a.textContent === 'Ann Lee')
    expect(link?.attrs.href).toBe('#/admin/members/123456789012345678901')
  })

  it('falls back to Invite accepted without a profile and links nothing for a member', async () => {
    apiMock.mockResolvedValueOnce({
      status: 200,
      body: {
        items: [invite('accepted'), invite('accepted', { acceptedByProfile: { name: 'Bo' } })],
        nextCursor: null,
        invites: { pending: 0, available: 3 },
        invitesOpen: true,
      },
    })
    await renderInvites(asElement(root), ctx({ name: 'invites' }))
    expect(text(root)).toContain('Invite accepted')
    expect(text(root)).not.toContain('joined as')
    expect(text(root)).toContain('Bo')
    expect(byTag(root, 'a').some((a) => a.attrs.href?.startsWith('#/admin/members/'))).toBe(false)
  })

  it('tells the admin there is no limit and shows the empty state', async () => {
    apiMock.mockResolvedValueOnce({
      status: 200,
      body: { items: [], nextCursor: null, invites: null, invitesOpen: true },
    })
    await renderInvites(asElement(root), ctx({ name: 'invites' }, true))
    expect(text(root)).toContain('As admin, your invites have no limit.')
    expect(text(root)).toContain('No invites sent yet')
  })

  it('shows invites switched off and handles errors', async () => {
    apiMock.mockResolvedValueOnce({
      status: 200,
      body: { items: [], nextCursor: null, invites: null, invitesOpen: false },
    })
    await renderInvites(asElement(root), ctx({ name: 'invites' }))
    expect(text(root)).toContain('Invites are switched off.')

    apiMock.mockResolvedValueOnce({ status: 503, body: { error: 'unavailable' } })
    await renderInvites(asElement(root), ctx({ name: 'invites' }))
    expect(toastMock).toHaveBeenCalledWith(expect.any(String), 'error')

    apiMock.mockResolvedValueOnce({ status: 401, body: {} })
    await renderInvites(asElement(root), ctx({ name: 'invites' }))
    expect(onSignedOut).toHaveBeenCalled()
  })

  it('sends an invite and maps server answers', async () => {
    const empty = {
      status: 200,
      body: {
        items: [],
        nextCursor: null,
        invites: { pending: 0, available: 3 },
        invitesOpen: true,
      },
    }
    apiMock.mockResolvedValueOnce(empty)
    await renderInvites(asElement(root), ctx({ name: 'invites' }))
    const form = byTag(root, 'form')[0] as FakeNode
    const input = byTag(form, 'input')[0] as FakeNode

    input.value = 'not-an-email'
    expect(form.fire('submit').defaultPrevented).toBe(true)
    expect(apiMock).toHaveBeenCalledTimes(1)

    input.value = 'friend@gmail.com'
    apiMock.mockResolvedValueOnce({ status: 409, body: { error: 'already_member' } })
    form.fire('submit')
    await flush()
    expect(text(form)).toContain('This person is already a member.')

    apiMock.mockResolvedValueOnce({ status: 500, body: { error: 'boom' } })
    form.fire('submit')
    await flush()

    apiMock.mockResolvedValueOnce({ status: 401, body: {} })
    form.fire('submit')
    await flush()
    expect(onSignedOut).toHaveBeenCalled()

    apiMock.mockResolvedValueOnce({ status: 201, body: {} })
    apiMock.mockResolvedValueOnce(empty)
    form.fire('submit')
    await flush()
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/invites', {
      method: 'POST',
      body: { email: 'friend@gmail.com' },
    })
    expect(toastMock).toHaveBeenCalledWith('Invite sent to friend@gmail.com', 'success')
    expect(input.value).toBe('')

    input.value = 'friend@gmail.com'
    apiMock.mockResolvedValueOnce({ status: 403, body: { error: 'invites_off' } })
    form.fire('submit')
    await flush()
    expect(text(root)).toContain('Invites are switched off.')
  })
})

const STATS = {
  days: [
    { date: '2026-12-02', clicks: 5, bots: 1 },
    { date: '2026-12-01', clicks: 9, bots: 0 },
  ],
  totals: {
    clicks: 14,
    bots: 1,
    countries: [['AE', 10]],
    referrers: [['', 14]],
    devices: [['mobile', 14]],
  },
  updatedAt: '2026-12-02T08:15:00Z',
  runTimes: ['02:15', '14:15'],
}

describe('renderStats', () => {
  const route = { name: 'stats', code: 'abc' } as const

  it('draws tiles, chart and bar cards', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: STATS })
    await renderStats(asElement(root), ctx(route))
    expect(text(root)).toContain('Stats for example.com/abc')
    expect(text(root)).toContain('Human clicks14')
    expect(text(root)).toContain('Best day9')
    expect(text(root)).toContain('Clicks per day')
    const classes = root.all().map((n) => n.attrs.class ?? '')
    expect(classes.filter((c) => c.includes('bar-humans')).length).toBeGreaterThan(0)
    expect(classes.filter((c) => c.includes('bar-bots')).length).toBeGreaterThan(0)
    expect(classes.some((c) => c.includes('bg-primary'))).toBe(false)
    const details = root.all().find((n) => n.tag === 'details') as FakeNode
    const howLink = byTag(root, 'a').find((a) => a.textContent === 'How it’s counted')
    expect(howLink?.fire('click').defaultPrevented).toBe(true)
    expect(details.open).toBe(true)
  })

  it('moves the hash for presets, the custom form and the toggle', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: STATS })
    await renderStats(asElement(root), ctx(route))
    button(root, '7d')?.fire('click')
    expect(location.hash).toMatch(/^#\/links\/abc\/stats\?from=\d{4}-\d{2}-\d{2}&to=/)
    const custom = root.all().find((n) => n.id === 'custom-range') as FakeNode
    button(root, 'Custom')?.fire('click')
    expect(custom.classList.contains('hidden')).toBe(false)
    const [from, to] = byTag(root, 'input') as [FakeNode, FakeNode]
    from.value = '2026-11-01'
    to.value = '2026-11-30'
    byTag(root, 'form')[0]?.fire('submit')
    expect(location.hash).toBe('#/links/abc/stats?from=2026-11-01&to=2026-11-30')
  })

  it('shows the empty state when nothing was counted', async () => {
    const none = { ...STATS, days: [], totals: { ...STATS.totals, clicks: 0, bots: 0 } }
    apiMock.mockResolvedValueOnce({ status: 200, body: none })
    await renderStats(asElement(root), ctx(route))
    expect(text(root)).toContain('No clicks in this range')
    expect(text(root)).toContain('Stats update 2 times a day.')
  })

  it('handles a bad range, an error and a signed-out answer', async () => {
    apiMock.mockResolvedValueOnce({ status: 400, body: { error: 'invalid_range' } })
    await renderStats(asElement(root), ctx(route))
    const custom = root.all().find((n) => n.id === 'custom-range') as FakeNode
    expect(custom.classList.contains('hidden')).toBe(false)

    apiMock.mockResolvedValueOnce({ status: 503, body: { error: 'unavailable' } })
    await renderStats(asElement(root), ctx(route))
    expect(root.all().some((n) => n.attrs.class?.includes('alert-error'))).toBe(true)

    apiMock.mockResolvedValueOnce({ status: 401, body: {} })
    await renderStats(asElement(root), ctx(route))
    expect(onSignedOut).toHaveBeenCalled()
  })
})
