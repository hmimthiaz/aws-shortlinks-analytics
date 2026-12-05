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
})
