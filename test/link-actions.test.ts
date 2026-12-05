import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import { createLinkActions, type LinkActor } from '../functions/app/link-actions.js'
import type { LinkView } from '../functions/app/link-store.js'
import { settingsFromConfig } from '../src/shared/settings.js'

const config = loadConfig('test/fixtures/deploy.json')
const settings = settingsFromConfig(config, { app: `app.${config.domain}` })
const NOW = '2026-12-02T06:00:00.000Z'
const MEMBER: LinkActor = { googleSub: '222', isAdmin: false }
const ADMIN: LinkActor = { googleSub: '1234567890', isAdmin: true }

function view(code: string, extra: Partial<LinkView> = {}): LinkView {
  return { code, status: 'active', createdAt: NOW, destination: 'https://example.org/', ...extra }
}

function setup() {
  const links = {
    create: vi.fn().mockResolvedValue({ ok: true, link: view('new', { ownerId: '222' }) }),
    get: vi.fn().mockResolvedValue(view('abc', { ownerId: '111' })),
    ownerLinks: vi.fn(),
    ownerCounts: vi.fn(),
    allLinks: vi.fn(),
    update: vi.fn(),
    clearSafety: vi.fn(),
    softDelete: vi.fn(),
    restore: vi.fn(),
    markRemovedByAdmin: vi.fn(),
  }
  const quota = {
    reserveLink: vi.fn().mockResolvedValue({ ok: true, date: '2026-12-02' }),
    releaseLink: vi.fn().mockResolvedValue(undefined),
  }
  const checkLink = vi.fn().mockResolvedValue({
    ok: true,
    reached: true,
    addresses: ['https://example.org/'],
    chain: ['example.org/'],
  })
  const actions = createLinkActions({
    links,
    quota,
    readDays: vi.fn().mockResolvedValue([]),
    checkLink,
    blocklist: { list: vi.fn().mockResolvedValue([]) } as never,
    settings,
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now: () => Date.UTC(2026, 11, 2, 6),
  })
  return { actions, links, quota, checkLink }
}

describe('link actions', () => {
  it('refuses a custom code from a member', async () => {
    const { actions } = setup()
    const result = await actions.create(MEMBER, {
      destination: 'https://example.org/a',
      code: 'abc',
    })
    expect(result).toEqual({ status: 400, body: { error: 'invalid_request' } })
  })

  it('reserves quota for a member and releases it when the check refuses', async () => {
    const { actions, quota, checkLink } = setup()
    checkLink.mockResolvedValueOnce({ ok: false, reason: 'web_risk' })
    await actions.create(MEMBER, { destination: 'https://example.org/a' })
    expect(quota.reserveLink).toHaveBeenCalledTimes(1)
    expect(quota.releaseLink).toHaveBeenCalledTimes(1)
  })

  it('never reserves quota for the admin', async () => {
    const { actions, quota } = setup()
    await actions.create(ADMIN, { destination: 'https://example.org/a' })
    expect(quota.reserveLink).not.toHaveBeenCalled()
  })

  it('hides another member’s link', async () => {
    const { actions } = setup()
    expect(await actions.visibleLink('abc', MEMBER)).toBeUndefined()
  })

  it('refuses a member patch on a locked link', async () => {
    const { actions } = setup()
    const link = view('abc', { ownerId: '222', adminDisabled: true })
    const result = await actions.patch('abc', link, MEMBER, { disabled: false })
    expect(result.status).toBe(409)
    expect(result.body.error).toBe('link_locked')
  })

  it('refuses to restore a link that is not deleted', async () => {
    const { actions } = setup()
    const result = await actions.restore('abc', view('abc', { ownerId: '222' }), MEMBER)
    expect(result).toEqual({ status: 409, body: { error: 'link_not_deleted' } })
  })

  it('marks only another member\u2019s link as removed by the admin', async () => {
    const { actions, links } = setup()
    links.softDelete.mockResolvedValue({ ok: true, link: view('abc') })
    await actions.softDelete('abc', view('abc', { ownerId: '222' }), ADMIN)
    expect(links.softDelete).toHaveBeenLastCalledWith('abc', NOW, undefined, true)
    await actions.softDelete('own', view('own', { ownerId: ADMIN.googleSub }), ADMIN)
    expect(links.softDelete).toHaveBeenLastCalledWith('own', NOW, undefined, false)
  })

  it('marks another member\u2019s already-deleted link as removed when the admin deletes it', async () => {
    const { actions, links } = setup()
    const deleted = view('abc', { ownerId: '222', deletedAt: NOW })
    links.markRemovedByAdmin.mockResolvedValue({
      ok: true,
      link: { ...deleted, deletedBy: 'admin' },
    })
    const result = await actions.softDelete('abc', deleted, ADMIN)
    expect(result.status).toBe(200)
    expect(links.markRemovedByAdmin).toHaveBeenCalledWith('abc', NOW)
    expect(links.softDelete).not.toHaveBeenCalled()
  })

  it.each([
    [
      'the admin\u2019s own deleted link',
      view('own', { ownerId: ADMIN.googleSub, deletedAt: NOW }),
      ADMIN,
    ],
    [
      'a link already marked',
      view('abc', { ownerId: '222', deletedAt: NOW, deletedBy: 'admin' }),
      ADMIN,
    ],
    ['a member\u2019s own deleted link', view('abc', { ownerId: '222', deletedAt: NOW }), MEMBER],
  ] as const)('answers link_deleted for %s', async (_label, link, actor) => {
    const { actions, links } = setup()
    const result = await actions.softDelete(link.code, link, actor)
    expect(result.status).toBe(409)
    expect(result.body.error).toBe('link_deleted')
    expect(links.markRemovedByAdmin).not.toHaveBeenCalled()
  })

  it('refuses a member restore of a link the admin deleted, before any write', async () => {
    const { actions, links } = setup()
    const link = view('abc', { ownerId: '222', deletedAt: NOW, deletedBy: 'admin' })
    const result = await actions.restore('abc', link, MEMBER)
    expect(result).toEqual({
      status: 409,
      body: {
        error: 'removed_by_admin',
        message: 'An admin removed this link, so it cannot be restored.',
      },
    })
    expect(links.restore).not.toHaveBeenCalled()
  })
})
