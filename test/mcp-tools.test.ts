import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import { createLinkActions } from '../functions/app/link-actions.js'
import type { LinkView } from '../functions/app/link-store.js'
import type { McpActor } from '../functions/mcp/actor.js'
import { createTools, STATS_TOOL, toolDefinitions } from '../functions/mcp/tools.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { testBlockedCodes } from './helpers/blocked-codes.js'

const config = loadConfig('test/fixtures/deploy.json')
const settings = settingsFromConfig(config, { app: `app.${config.domain}` })
const NOW = Date.parse('2026-12-05T10:00:00Z')
const ADMIN: McpActor = { googleSub: '1234567890', isAdmin: false, grantId: 'G' }
const MEMBER: McpActor = { googleSub: '42', isAdmin: false, grantId: 'H' }
const LINK: LinkView = {
  code: 'k7f2qax',
  status: 'active',
  createdAt: '2026-12-01T00:00:00.000Z',
  destination: 'https://example.org/',
  ownerId: '42',
  redirectChain: ['example.org/'],
}

const ADMIN_LINK: LinkView = {
  ...LINK,
  code: 'own1234',
  ownerId: '1234567890',
  destinationEditedAt: new Date(NOW - 60 * 60 * 1000).toISOString(),
}
const LOCKED_LINK: LinkView = {
  ...LINK,
  code: 'lock123',
  ownerId: '1234567890',
  status: 'disabled',
  adminDisabled: true,
}
const STORED = [LINK, ADMIN_LINK, LOCKED_LINK]

function setup(actor: McpActor) {
  const links = {
    create: vi.fn(),
    get: vi
      .fn()
      .mockImplementation((code: string) =>
        Promise.resolve(STORED.find((link) => link.code === code)),
      ),
    ownerLinks: vi.fn().mockResolvedValue({ links: [LINK] }),
    ownerCounts: vi.fn().mockResolvedValue({ active: 1, deleted: 0 }),
    allLinks: vi.fn(),
    update: vi.fn(),
    clearSafety: vi.fn(),
    softDelete: vi.fn(),
    restore: vi.fn(),
    markRemovedByAdmin: vi.fn(),
  }
  const readDays = vi.fn().mockResolvedValue([
    {
      sk: 'DAY#2026-12-05',
      clicks: 3,
      bots: 1,
      updatedAt: '2026-12-05T09:00:00.000Z',
      countries: { AE: 7, US: 6, GB: 5, DE: 4, FR: 3, IN: 2, JP: 1 },
    },
  ])
  const quota = { reserveLink: vi.fn(), releaseLink: vi.fn() }
  const checkLink = vi.fn()
  const actions = createLinkActions({
    links,
    quota,
    readDays,
    checkLink,
    blocklist: { list: vi.fn().mockResolvedValue([]) } as never,
    blockedCodes: testBlockedCodes,
    settings,
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now: () => NOW,
  })
  const tools = createTools(
    { actions, domain: 'example.com', timeZone: 'Asia/Dubai', now: () => NOW },
    actor,
  )
  return { tools, links, readDays, quota, checkLink }
}

describe('read-only MCP tools', () => {
  it('shows the admin no link, no stats and no QR code', async () => {
    const { tools, readDays } = setup(ADMIN)
    for (const name of ['get_link', STATS_TOOL, 'get_link_qr']) {
      const result = await tools.call(name, { code: 'k7f2qax' })
      expect(result?.isError).toBe(true)
      expect(result?.content[0]?.text).toBe('No link with that code.')
      expect(result?.content[0]?.text).not.toContain('<svg')
    }
    expect(readDays).not.toHaveBeenCalled()
  })

  it('reads the stats of a member’s own link over the last 7 local days', async () => {
    const { tools, readDays } = setup(MEMBER)
    const result = await tools.call(STATS_TOOL, { code: 'k7f2qax' })
    expect(readDays).toHaveBeenCalledTimes(1)
    expect(readDays).toHaveBeenCalledWith('k7f2qax', '2026-11-29', '2026-12-05')
    expect(result?.structuredContent).toMatchObject({
      code: 'k7f2qax',
      from: '2026-11-29',
      to: '2026-12-05',
      totals: { clicks: 3, bots: 1 },
    })
    expect((result?.structuredContent?.countries as unknown[]).length).toBe(5)
    expect(result?.structuredContent?.days).toHaveLength(7)
  })

  it('returns the QR code as SVG text', async () => {
    const { tools } = setup(MEMBER)
    const result = await tools.call('get_link_qr', { code: 'k7f2qax' })
    expect(result?.content[0]?.text.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(
      true,
    )
    expect(result?.structuredContent).toBeUndefined()
  })

  it('lists 25 links a page and maps deleted to 1', async () => {
    const { tools, links } = setup(MEMBER)
    const result = await tools.call('list_links', { deleted: true })
    expect(links.ownerLinks).toHaveBeenCalledWith('42', { deleted: true, limit: 25 }, undefined)
    expect(result?.structuredContent).toMatchObject({
      items: [{ code: 'k7f2qax', shortUrl: 'https://example.com/k7f2qax', paused: false }],
      nextCursor: null,
    })
  })

  it('lists links without counting them', async () => {
    const { tools, links } = setup(MEMBER)
    await tools.call('list_links', {})
    expect(links.ownerCounts).not.toHaveBeenCalled()
  })

  it('answers a malformed code as not found without asking the actions', async () => {
    const { tools, links } = setup(MEMBER)
    const result = await tools.call('get_link', { code: 'AB' })
    expect(result).toMatchObject({ isError: true, content: [{ text: 'No link with that code.' }] })
    expect(links.get).not.toHaveBeenCalled()
  })

  it('names the first bad argument', async () => {
    const { tools } = setup(MEMBER)
    const result = await tools.call('get_link', { code: 'k7f2qax', extra: 1 })
    expect(result?.isError).toBe(true)
    expect(result?.content[0]?.text).toMatch(/^Check the arguments/)
  })

  it('never exposes the owner, in any tool output', async () => {
    const { tools } = setup(MEMBER)
    const texts = await Promise.all(
      ['get_link', STATS_TOOL].map(async (name) =>
        JSON.stringify(await tools.call(name, { code: 'k7f2qax' })),
      ),
    )
    texts.push(JSON.stringify(await tools.call('list_links', {})))
    for (const text of texts) {
      expect(text).not.toContain('ownerId')
      expect(text).not.toContain('redirectChain')
    }
  })
})

describe('write MCP tools', () => {
  it('lists every tool in order', () => {
    const { tools } = setup(MEMBER)
    expect((tools.list() as { name: string }[]).map((tool) => tool.name)).toEqual([
      'create_link',
      'list_links',
      'get_link',
      'update_link',
      'delete_link',
      'restore_link',
      'link_stats',
      'get_link_qr',
    ])
  })

  it('never lets the admin change a member’s link', async () => {
    const { tools, links } = setup(ADMIN)
    const calls: [string, Record<string, unknown>][] = [
      ['update_link', { code: 'k7f2qax', disabled: true }],
      ['delete_link', { code: 'k7f2qax' }],
      ['restore_link', { code: 'k7f2qax' }],
    ]
    for (const [name, args] of calls) {
      const result = await tools.call(name, args)
      expect(result).toMatchObject({
        isError: true,
        content: [{ text: 'No link with that code.' }],
      })
    }
    expect(links.update).not.toHaveBeenCalled()
    expect(links.softDelete).not.toHaveBeenCalled()
    expect(links.restore).not.toHaveBeenCalled()
  })

  it('holds the admin to the daily link quota', async () => {
    const { tools, quota, checkLink } = setup(ADMIN)
    quota.reserveLink.mockResolvedValue({ ok: false })
    const result = await tools.call('create_link', { destination: 'https://example.org/a' })
    expect(quota.reserveLink).toHaveBeenCalledWith('1234567890', NOW)
    expect(result).toMatchObject({
      isError: true,
      content: [{ text: 'You can create 20 links a day. Try again tomorrow.' }],
    })
    expect(checkLink).not.toHaveBeenCalled()
  })

  it('holds the admin to the edit cooldown', async () => {
    const { tools, links } = setup(ADMIN)
    const result = await tools.call('update_link', {
      code: 'own1234',
      destination: 'https://example.org/new',
    })
    expect(result?.isError).toBe(true)
    expect(result?.content[0]?.text).toMatch(/^You can change this destination again after /)
    expect(links.update).not.toHaveBeenCalled()
  })

  it('holds the admin to a site lock on their own link', async () => {
    const { tools, links } = setup(ADMIN)
    const result = await tools.call('update_link', { code: 'lock123', disabled: false })
    expect(result?.isError).toBe(true)
    expect(result?.content[0]?.text).toMatch(/^This link was disabled by /)
    expect(links.update).not.toHaveBeenCalled()
  })

  it('passes a custom code through to create_link', async () => {
    const { tools, quota, checkLink, links } = setup(MEMBER)
    quota.reserveLink.mockResolvedValue({ ok: true })
    checkLink.mockResolvedValue({ ok: true, finalUrl: 'https://example.org/a' })
    links.create.mockResolvedValue({ ok: true, link: { ...LINK, code: 'my-name' } })
    const result = await tools.call('create_link', {
      destination: 'https://example.org/a',
      code: 'my-name',
    })
    expect(result?.isError).toBeUndefined()
    expect(links.create).toHaveBeenCalledWith(expect.objectContaining({ code: 'my-name' }))
  })

  it('treats an empty code as no code', async () => {
    const { tools, quota, checkLink, links } = setup(MEMBER)
    quota.reserveLink.mockResolvedValue({ ok: true })
    checkLink.mockResolvedValue({ ok: true, finalUrl: 'https://example.org/a' })
    links.create.mockResolvedValue({ ok: true, link: LINK })
    const result = await tools.call('create_link', {
      destination: 'https://example.org/a',
      code: '',
    })
    expect(result?.isError).toBeUndefined()
    expect(links.create).toHaveBeenCalledWith(expect.not.objectContaining({ code: '' }))
  })

  it.each([['paypal'], ['admin']])('refuses the reserved code %s as unavailable', async (code) => {
    const { tools, quota, links } = setup(MEMBER)
    const result = await tools.call('create_link', { destination: 'https://example.org/a', code })
    expect(result).toMatchObject({
      isError: true,
      content: [{ text: "This code isn't available." }],
    })
    expect(quota.reserveLink).not.toHaveBeenCalled()
    expect(links.create).not.toHaveBeenCalled()
  })

  it.each([['\u212Aill'], ['café'], ['a'.repeat(51)]])(
    'gives the invalid_code message for %s, not an arguments error',
    async (code) => {
      const { tools, quota } = setup(MEMBER)
      const result = await tools.call('create_link', {
        destination: 'https://example.org/a',
        code,
      })
      expect(result).toMatchObject({
        isError: true,
        content: [{ text: 'Use 3-50 letters or digits, single - or _ between them.' }],
      })
      expect(quota.reserveLink).not.toHaveBeenCalled()
    },
  )

  it('says a taken code is never reused', async () => {
    const { tools, quota } = setup(MEMBER)
    const result = await tools.call('create_link', {
      destination: 'https://example.org/a',
      code: 'own1234',
    })
    expect(result).toMatchObject({
      isError: true,
      content: [{ text: 'That code is taken (codes are never reused).' }],
    })
    expect(quota.reserveLink).not.toHaveBeenCalled()
  })

  it('offers an optional code on create_link and still requires only destination', () => {
    const { tools } = setup(MEMBER)
    const create = (tools.list() as { name: string; inputSchema: Record<string, unknown> }[]).find(
      (tool) => tool.name === 'create_link',
    )
    const schema = create?.inputSchema as {
      properties: Record<string, unknown>
      required: string[]
    }
    expect(Object.keys(schema.properties)).toEqual(['destination', 'code'])
    expect(schema.required).toEqual(['destination'])
  })

  it('needs a destination or disabled on update_link', async () => {
    const { tools, links } = setup(MEMBER)
    const result = await tools.call('update_link', { code: 'k7f2qax' })
    expect(result?.isError).toBe(true)
    expect(result?.content[0]?.text).toMatch(/^Check the arguments/)
    expect(links.get).not.toHaveBeenCalled()
  })

  it('returns restoreUntil when a member deletes their link', async () => {
    const { tools, links } = setup(MEMBER)
    links.softDelete.mockResolvedValue({
      ok: true,
      link: { ...LINK, status: 'deleted', deletedAt: '2026-12-05T10:00:00.000Z' },
    })
    const result = await tools.call('delete_link', { code: 'k7f2qax' })
    expect(links.softDelete).toHaveBeenCalledWith('k7f2qax', '2026-12-05T10:00:00.000Z', '42')
    expect(result?.structuredContent).toMatchObject({ code: 'k7f2qax', deleted: true })
    expect(typeof result?.structuredContent?.restoreUntil).toBe('string')
  })

  it('marks a link the site removed and refuses to restore it', async () => {
    const { tools, links } = setup(MEMBER)
    const removed: LinkView = {
      ...LINK,
      status: 'disabled',
      deletedAt: '2026-12-04T10:00:00.000Z',
      deletedBy: 'admin',
    }
    links.get.mockResolvedValue(removed)
    const shown = await tools.call('get_link', { code: 'k7f2qax' })
    expect(shown?.structuredContent?.link).toMatchObject({ removedBySite: true })
    expect(shown?.structuredContent?.link).not.toHaveProperty('restoreUntil')
    const result = await tools.call('restore_link', { code: 'k7f2qax' })
    expect(result?.isError).toBe(true)
    expect(result?.content[0]?.text).toContain('An admin removed this link')
    expect(links.restore).not.toHaveBeenCalled()
  })
})

describe('delete_link description', () => {
  it('promises the link stops within about a minute, not at once', () => {
    const tool = toolDefinitions().find((t) => t.name === 'delete_link')
    expect(tool?.description).not.toContain('at once')
  })
})
