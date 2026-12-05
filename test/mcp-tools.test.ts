import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import { createLinkActions } from '../functions/app/link-actions.js'
import type { LinkView } from '../functions/app/link-store.js'
import type { McpActor } from '../functions/mcp/actor.js'
import { createTools, STATS_TOOL } from '../functions/mcp/tools.js'
import { settingsFromConfig } from '../src/shared/settings.js'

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

function setup(actor: McpActor) {
  const links = {
    create: vi.fn(),
    get: vi
      .fn()
      .mockImplementation((code: string) => Promise.resolve(code === LINK.code ? LINK : undefined)),
    ownerLinks: vi.fn().mockResolvedValue({ links: [LINK] }),
    ownerCounts: vi.fn().mockResolvedValue({ active: 1, deleted: 0 }),
    allLinks: vi.fn(),
    update: vi.fn(),
    clearSafety: vi.fn(),
    softDelete: vi.fn(),
    restore: vi.fn(),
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
  const actions = createLinkActions({
    links,
    quota: { reserveLink: vi.fn(), releaseLink: vi.fn() },
    readDays,
    checkLink: vi.fn(),
    blocklist: { list: vi.fn().mockResolvedValue([]) } as never,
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
  return { tools, links, readDays }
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
