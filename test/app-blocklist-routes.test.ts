import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import { createApi } from '../functions/app/api.js'
import type { IdClaims } from '../functions/app/id-token.js'
import type { BlocklistEntry } from '../src/check/blocklist.js'
import type { InviteStore } from '../functions/app/invite-store.js'
import type { RequestStore } from '../functions/app/request-store.js'
import { disabledMailer } from './helpers/mailer.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { testBlockedCodes } from './helpers/blocked-codes.js'

const claims: IdClaims = {
  sub: 'sub-1',
  email: 'ops@example.com',
  emailVerified: true,
  googleSub: '1234567890',
  hd: null,
}
const actor = {
  claims,
  googleSub: '1234567890',
  emailNorm: 'ops@example.com',
  isAdmin: true,
  state: 'member' as const,
}
const config = loadConfig('test/fixtures/deploy.json')
const NOW = '2026-12-02T06:00:00.000Z'
const ID = 'abcdefghijkl'

function entry(extra: Partial<BlocklistEntry> = {}): BlocklistEntry {
  return {
    entryId: ID,
    kind: 'domain',
    value: 'evil.test',
    type: 'phishing',
    reason: 'reported',
    addedBy: 'ops@example.com',
    createdAt: NOW,
    state: 'preview',
    ...extra,
  }
}

function setup() {
  const blocklist = {
    list: vi.fn().mockResolvedValue([]),
    get: vi.fn(),
    draft: vi.fn().mockResolvedValue(entry()),
    activate: vi.fn().mockResolvedValue('ok'),
    remove: vi.fn().mockResolvedValue(true),
    setPreviewCount: vi.fn(),
    saveSweep: vi.fn(),
    finishSweep: vi.fn(),
  }
  const startJob = vi.fn().mockResolvedValue(undefined)
  const api = createApi({
    links: {
      create: vi.fn(),
      get: vi.fn(),
      ownerLinks: vi.fn(),
      ownerCounts: vi.fn(),
      allLinks: vi.fn(),
      update: vi.fn(),
      clearSafety: vi.fn(),
      softDelete: vi.fn(),
      restore: vi.fn(),
      markRemovedByAdmin: vi.fn(),
    },
    quota: { reserveLink: vi.fn(), releaseLink: vi.fn() },
    readDays: vi.fn(),
    checkLink: vi.fn(),
    blocklist,
    blockedCodes: testBlockedCodes,
    startJob,
    requests: { get: vi.fn() } as unknown as RequestStore,
    messages: {} as never,
    invites: {
      counts: vi.fn().mockResolvedValue({ pending: 1, available: 4 }),
    } as unknown as InviteStore,
    members: {} as never,
    tableName: 'data',
    send: vi.fn(),
    mailer: disabledMailer(),
    loadAddressKey: () => Promise.resolve('k'),
    admin: { email: 'ops@example.com', googleSub: '1234567890' },
    settings: settingsFromConfig(config, { app: `app.${config.domain}` }),
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now: () => Date.parse(NOW),
  })
  const call = (
    method: string,
    path: string,
    body?: unknown,
    query: Record<string, string | undefined> = {},
  ) => api({ method, path, query, body, claims, actor })
  return { blocklist, startJob, call }
}

const BODY = { kind: 'domain', value: 'Evil.TEST', type: 'phishing', reason: 'reported' }
const parse = (r: { body?: string }) => JSON.parse(r.body ?? '{}') as Record<string, unknown>

describe('blocklist routes', () => {
  it('lists entries', async () => {
    const { blocklist, call } = setup()
    blocklist.list.mockResolvedValue([entry()])
    const res = await call('GET', '/api/admin/blocklist')
    expect(res.statusCode).toBe(200)
    expect(parse(res)).toEqual({
      items: [entry()],
      nextCursor: null,
      counts: { preview: 1, active: 0, removed: 0 },
    })
  })

  it('orders newest first and breaks createdAt ties by entryId', async () => {
    const { blocklist, call } = setup()
    blocklist.list.mockResolvedValue([
      entry({ entryId: 'aaaaaaaaaaaa', createdAt: '2026-12-01T00:00:00.000Z' }),
      entry({ entryId: 'bbbbbbbbbbbb' }),
      entry({ entryId: 'cccccccccccc' }),
    ])
    const res = await call('GET', '/api/admin/blocklist')
    const ids = (parse(res).items as BlocklistEntry[]).map((e) => e.entryId)
    expect(ids).toEqual(['cccccccccccc', 'bbbbbbbbbbbb', 'aaaaaaaaaaaa'])
  })

  it('pages across batches without duplicates or gaps', async () => {
    const { blocklist, call } = setup()
    const all = Array.from({ length: 30 }, (_, i) =>
      entry({
        entryId: `id${String(i).padStart(10, '0')}`,
        createdAt: `2026-12-02T06:00:${String(i).padStart(2, '0')}.000Z`,
      }),
    )
    blocklist.list.mockResolvedValue(all)
    const first = parse(await call('GET', '/api/admin/blocklist'))
    expect((first.items as unknown[]).length).toBe(25)
    expect(first.nextCursor).toEqual(expect.any(String))
    const second = parse(
      await call('GET', '/api/admin/blocklist', undefined, {
        cursor: first.nextCursor as string,
      }),
    )
    expect((second.items as unknown[]).length).toBe(5)
    expect(second.nextCursor).toBeNull()
    expect(second).not.toHaveProperty('counts')
    const ids = [...(first.items as BlocklistEntry[]), ...(second.items as BlocklistEntry[])].map(
      (e) => e.entryId,
    )
    expect(ids).toEqual(all.map((e) => e.entryId).reverse())
  })

  it('pages mixed-case ids that share one createdAt without skips or duplicates', async () => {
    const { blocklist, call } = setup()
    const letters = 'aAbBcCdDeEfFgGhHiIjJkKlLmMnNoO'
    const all = [...letters].map((letter) => entry({ entryId: `${letter}-entry-0001` }))
    blocklist.list.mockResolvedValue(all)
    const first = parse(await call('GET', '/api/admin/blocklist'))
    const second = parse(
      await call('GET', '/api/admin/blocklist', undefined, {
        cursor: first.nextCursor as string,
      }),
    )
    expect(second.nextCursor).toBeNull()
    const ids = [...(first.items as BlocklistEntry[]), ...(second.items as BlocklistEntry[])].map(
      (e) => e.entryId,
    )
    const expected = all.map((e) => e.entryId).sort((a, b) => (a < b ? 1 : -1))
    expect(ids).toEqual(expected)
    expect(new Set(ids).size).toBe(30)
  })

  it('filters by state, category and q; counts ignore filters', async () => {
    const { blocklist, call } = setup()
    blocklist.list.mockResolvedValue([
      entry({ entryId: 'aaaaaaaaaaaa', type: 'spam', value: 'evil.test' }),
      entry({ entryId: 'bbbbbbbbbbbb', type: 'spam', value: 'other.test', reason: 'EVIL ring' }),
      entry({ entryId: 'cccccccccccc', type: 'malware', value: 'evil.test' }),
      entry({ entryId: 'dddddddddddd', type: 'spam', value: 'evil.test', state: 'active' }),
      entry({ entryId: 'eeeeeeeeeeee', value: 'gone.test', state: 'removed' }),
    ])
    const ids = async (query: Record<string, string>) =>
      (parse(await call('GET', '/api/admin/blocklist', undefined, query)).items as BlocklistEntry[])
        .map((e) => e.entryId)
        .sort()
    expect(await ids({ state: 'active' })).toEqual(['dddddddddddd'])
    expect(await ids({ category: 'malware' })).toEqual(['cccccccccccc'])
    expect(await ids({ q: 'evil' })).toEqual([
      'aaaaaaaaaaaa',
      'bbbbbbbbbbbb',
      'cccccccccccc',
      'dddddddddddd',
    ])
    expect(await ids({ state: 'preview', category: 'spam', q: 'evil' })).toEqual([
      'aaaaaaaaaaaa',
      'bbbbbbbbbbbb',
    ])
    const filtered = parse(await call('GET', '/api/admin/blocklist', undefined, { q: 'zzz' }))
    expect(filtered.items).toEqual([])
    expect(filtered.counts).toEqual({ preview: 3, active: 1, removed: 1 })
  })

  it('rejects bad list params and cursors', async () => {
    const { call } = setup()
    const bad = await call('GET', '/api/admin/blocklist', undefined, { state: 'draft' })
    expect(bad.statusCode).toBe(400)
    expect(parse(bad)).toEqual({ error: 'invalid_request' })
    const cursor = await call('GET', '/api/admin/blocklist', undefined, { cursor: '%%%' })
    expect(cursor.statusCode).toBe(400)
    expect(parse(cursor)).toEqual({ error: 'invalid_cursor' })
  })

  it('drafts an entry and starts the preview', async () => {
    const { blocklist, startJob, call } = setup()
    const res = await call('POST', '/api/admin/blocklist', BODY)
    expect(res.statusCode).toBe(201)
    expect(blocklist.draft).toHaveBeenCalledWith({
      kind: 'domain',
      value: 'evil.test',
      type: 'phishing',
      reason: 'reported',
      addedBy: 'ops@example.com',
      privateSuffix: false,
      now: NOW,
    })
    expect(startJob).toHaveBeenCalledWith({ mode: 'preview', entryId: ID })
  })

  it('asks for confirmation on a private suffix', async () => {
    const { blocklist, call } = setup()
    const body = { ...BODY, value: 'github.io' }
    const res = await call('POST', '/api/admin/blocklist', body)
    expect(res.statusCode).toBe(409)
    expect(parse(res).error).toBe('confirm_private_suffix')
    expect(blocklist.draft).not.toHaveBeenCalled()
    await call('POST', '/api/admin/blocklist', { ...body, confirmPrivateSuffix: true })
    expect(blocklist.draft).toHaveBeenCalledWith(expect.objectContaining({ privateSuffix: true }))
  })

  it('rejects bad values and bodies', async () => {
    const { blocklist, call } = setup()
    const code = async (body: unknown) => parse(await call('POST', '/api/admin/blocklist', body))
    expect(await code({ ...BODY, value: 'com' })).toMatchObject({ error: 'public_suffix' })
    expect(await code({ ...BODY, value: 'app.example.com' })).toMatchObject({
      error: 'own_domain',
    })
    for (const bad of [
      { ...BODY, extra: 1 },
      { ...BODY, type: 'x' },
      { ...BODY, reason: '  ' },
    ]) {
      expect(await code(bad)).toEqual({ error: 'invalid_request' })
    }
    expect(blocklist.draft).not.toHaveBeenCalled()
  })

  it('handles an already listed entry by state', async () => {
    const { blocklist, startJob, call } = setup()
    blocklist.list.mockResolvedValue([entry({ state: 'active' })])
    const active = await call('POST', '/api/admin/blocklist', BODY)
    expect(active.statusCode).toBe(409)
    expect(parse(active).error).toBe('entry_exists')
    expect(startJob).not.toHaveBeenCalled()

    const preview = entry({ entryId: 'zzzzzzzzzzzz' })
    blocklist.list.mockResolvedValue([preview])
    const again = await call('POST', '/api/admin/blocklist', BODY)
    expect(again.statusCode).toBe(200)
    expect(parse(again)).toEqual({ entry: preview })
    expect(startJob).toHaveBeenCalledWith({ mode: 'preview', entryId: 'zzzzzzzzzzzz' })
    expect(blocklist.draft).not.toHaveBeenCalled()

    blocklist.list.mockResolvedValue([entry({ state: 'removed' })])
    expect((await call('POST', '/api/admin/blocklist', BODY)).statusCode).toBe(201)
    expect(blocklist.draft).toHaveBeenCalledTimes(1)
  })

  it('confirms a counted draft and starts the sweep', async () => {
    const { blocklist, startJob, call } = setup()
    blocklist.get.mockResolvedValue(entry({ previewCount: 3 }))
    const res = await call('POST', `/api/admin/blocklist/${ID}/confirm`)
    expect(res.statusCode).toBe(200)
    expect(blocklist.activate).toHaveBeenCalledWith(ID, NOW)
    expect(startJob).toHaveBeenCalledWith({ mode: 'sweep', entryId: ID })
  })

  it('refuses confirm while the preview count is pending', async () => {
    const { blocklist, startJob, call } = setup()
    blocklist.get.mockResolvedValue(entry())
    const res = await call('POST', `/api/admin/blocklist/${ID}/confirm`)
    expect(res.statusCode).toBe(409)
    expect(parse(res).error).toBe('preview_pending')
    expect(blocklist.activate).not.toHaveBeenCalled()
    expect(startJob).not.toHaveBeenCalled()
  })

  it('answers confirm edge cases', async () => {
    const { blocklist, startJob, call } = setup()
    const path = `/api/admin/blocklist/${ID}/confirm`
    blocklist.get.mockResolvedValue(entry({ state: 'removed' }))
    expect((await call('POST', path)).statusCode).toBe(404)
    blocklist.get.mockResolvedValue(entry({ previewCount: 1 }))
    blocklist.activate.mockResolvedValue('not_found')
    expect((await call('POST', path)).statusCode).toBe(404)
    blocklist.activate.mockResolvedValue('not_preview')
    const res = await call('POST', path)
    expect(res.statusCode).toBe(409)
    expect(parse(res).error).toBe('entry_not_draft')
    expect(startJob).not.toHaveBeenCalled()
  })

  it('removes an entry', async () => {
    const { blocklist, call } = setup()
    const res = await call('DELETE', `/api/admin/blocklist/${ID}`)
    expect(res.statusCode).toBe(200)
    expect(parse(res)).toEqual({ removed: ID })
    expect(blocklist.remove).toHaveBeenCalledWith(ID, NOW)
    blocklist.remove.mockResolvedValue(false)
    expect((await call('DELETE', `/api/admin/blocklist/${ID}`)).statusCode).toBe(404)
  })

  it('re-enables links unless the entry is active', async () => {
    const { blocklist, startJob, call } = setup()
    const path = `/api/admin/blocklist/${ID}/reenable`
    blocklist.get.mockResolvedValue(entry({ state: 'active' }))
    const active = await call('POST', path)
    expect(active.statusCode).toBe(409)
    expect(parse(active).error).toBe('entry_active')
    expect(startJob).not.toHaveBeenCalled()
    blocklist.get.mockResolvedValue(entry({ state: 'removed' }))
    expect((await call('POST', path)).statusCode).toBe(202)
    blocklist.get.mockResolvedValue(undefined)
    expect((await call('POST', path)).statusCode).toBe(202)
    expect(startJob).toHaveBeenLastCalledWith({ mode: 'reenable', entryId: ID })
  })

  it('answers unknown paths and methods', async () => {
    const { call } = setup()
    expect((await call('GET', '/api/admin/blocklist/short')).statusCode).toBe(404)
    expect((await call('GET', `/api/admin/blocklist/${ID}/x`)).statusCode).toBe(404)
    expect((await call('PUT', '/api/admin/blocklist')).statusCode).toBe(405)
  })
})
