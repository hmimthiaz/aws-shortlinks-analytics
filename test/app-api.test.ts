import { describe, expect, it, vi } from 'vitest'
import { createApi, type ApiRequest } from '../functions/app/api.js'
import { encodeCursor, type LinkView } from '../functions/app/link-store.js'
import { linkKey } from '../src/shared/link-item.js'

const claims = {
  sub: 'sub-1',
  email: 'ops@example.com',
  emailVerified: true,
  googleSub: '1234567890',
}
const NOW = '2026-12-02T06:00:00.000Z'

function view(code: string): LinkView {
  return { code, status: 'active', createdAt: NOW, destination: 'https://example.org/' }
}

function setup() {
  const links = {
    create: vi.fn(),
    get: vi.fn(),
    list: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  }
  const blocklist = {
    list: vi.fn(),
    get: vi.fn(),
    draft: vi.fn(),
    activate: vi.fn(),
    remove: vi.fn(),
    setPreviewCount: vi.fn(),
    saveSweep: vi.fn(),
    finishSweep: vi.fn(),
  }
  const startJob = vi.fn().mockResolvedValue(undefined)
  const readDays = vi.fn().mockResolvedValue([])
  const checkLink = vi.fn().mockResolvedValue({
    ok: true,
    reached: true,
    addresses: ['https://example.org/'],
    chain: ['example.org/'],
  })
  const api = createApi({
    links: links,
    readDays,
    checkLink,
    blocklist,
    startJob,
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now: () => Date.UTC(2026, 11, 2, 6),
  })
  const call = (
    method: string,
    path: string,
    extra: Partial<Pick<ApiRequest, 'query' | 'body' | 'claims'>> = {},
  ) => api({ method, path, query: {}, body: undefined, claims, ...extra })
  return { links, readDays, checkLink, blocklist, startJob, call }
}

const parse = (result: { body?: string }) =>
  JSON.parse(result.body ?? '') as Record<string, unknown> & { nextCursor?: unknown }

describe('app api', () => {
  it('returns the signed-in email', async () => {
    const { call } = setup()
    const res = await call('GET', '/api/me')
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('{"email":"ops@example.com"}')
  })

  it('lists one page and encodes the next cursor', async () => {
    const { links, call } = setup()
    const [a, b] = [view('aaa'), view('bbb')]
    links.list.mockResolvedValue({ links: [a, b], nextKey: linkKey('bbb') })
    const res = await call('GET', '/api/links')
    expect(links.list).toHaveBeenCalledWith()
    expect(res.statusCode).toBe(200)
    expect(parse(res)).toEqual({ items: [a, b], nextCursor: encodeCursor(linkKey('bbb')) })
    links.list.mockResolvedValue({ links: [a] })
    expect(parse(await call('GET', '/api/links')).nextCursor).toBeNull()
  })

  it('passes a decoded cursor and rejects a bad one', async () => {
    const { links, call } = setup()
    links.list.mockResolvedValue({ links: [] })
    await call('GET', '/api/links', { query: { cursor: encodeCursor(linkKey('bbb')) } })
    expect(links.list).toHaveBeenCalledWith({ pk: 'LINK#bbb', sk: 'LINK' })
    links.list.mockClear()
    const res = await call('GET', '/api/links', { query: { cursor: 'bad!' } })
    expect(res.statusCode).toBe(400)
    expect(parse(res).error).toBe('invalid_cursor')
    expect(links.list).not.toHaveBeenCalled()
  })

  it('creates a link with and without a custom code', async () => {
    const { links, call } = setup()
    const link = view('abc')
    links.create.mockResolvedValue({ ok: true, link })
    const res = await call('POST', '/api/links', { body: { destination: 'https://Example.org' } })
    expect(links.create).toHaveBeenCalledWith({
      destination: 'https://example.org/',
      redirectChain: ['example.org/'],
      lastCheckedAt: NOW,
      ownerId: '1234567890',
      now: NOW,
    })
    expect(res.statusCode).toBe(201)
    expect(parse(res)).toEqual({ link })
    await call('POST', '/api/links', {
      body: { destination: 'https://Example.org', code: 'My-Link' },
    })
    expect(links.create).toHaveBeenLastCalledWith({
      destination: 'https://example.org/',
      redirectChain: ['example.org/'],
      lastCheckedAt: NOW,
      ownerId: '1234567890',
      now: NOW,
      code: 'my-link',
    })
  })

  it('checks the destination before creating', async () => {
    const { links, checkLink, call } = setup()
    links.create.mockResolvedValue({ ok: true, link: view('abc') })
    const res = await call('POST', '/api/links', { body: { destination: 'https://example.org' } })
    expect(checkLink).toHaveBeenCalledWith({
      url: 'https://example.org/',
      pool: 'member',
      googleSub: '1234567890',
    })
    expect(res.statusCode).toBe(201)
  })

  it.each([
    [
      { ok: false, reason: 'web_risk', threats: ['MALWARE'] },
      422,
      'link_refused',
      'Google Web Risk lists this address as unsafe.',
    ],
    [
      { ok: false, reason: 'blocklist', entryId: 'e1' },
      422,
      'link_refused',
      'This address is blocked on example.com.',
    ],
    [
      { ok: false, reason: 'check_unavailable' },
      503,
      'check_unavailable',
      "Couldn't check this link right now. Try again.",
    ],
    [
      { ok: false, reason: 'daily_limit' },
      429,
      'daily_limit',
      'Daily limit reached. Try again tomorrow.',
    ],
    [
      { ok: false, reason: 'check_busy' },
      429,
      'check_busy',
      'Another link check is running. Try again in a moment.',
    ],
  ])('refuses a create when the check fails: %o', async (result, status, error, message) => {
    const { links, checkLink, call } = setup()
    checkLink.mockResolvedValue(result)
    const res = await call('POST', '/api/links', { body: { destination: 'https://example.org' } })
    expect(res.statusCode).toBe(status)
    expect(parse(res)).toEqual({ error, message })
    expect(links.create).not.toHaveBeenCalled()
  })

  it('does not check an invalid destination or custom code', async () => {
    const { checkLink, call } = setup()
    const post = (body: unknown) => call('POST', '/api/links', { body })
    expect((await post({ destination: 'ftp://x' })).statusCode).toBe(400)
    expect((await post({ destination: 'https://example.org', code: 'admin' })).statusCode).toBe(400)
    expect(checkLink).not.toHaveBeenCalled()
  })

  it('checks a patched destination', async () => {
    const { links, checkLink, call } = setup()
    links.update.mockResolvedValue({ ok: true, link: view('abc') })
    const patch = (body: unknown) => call('PATCH', '/api/links/abc', { body })
    let res = await patch({ destination: 'https://example.net/' })
    expect(res.statusCode).toBe(200)
    expect(checkLink).toHaveBeenCalledWith({
      url: 'https://example.net/',
      pool: 'member',
      googleSub: '1234567890',
    })
    expect(links.update).toHaveBeenCalledWith(
      'abc',
      { destination: 'https://example.net/', redirectChain: ['example.org/'], lastCheckedAt: NOW },
      ['1234567890', 'sub-1', 'seed-script'],
      NOW,
    )
    links.update.mockClear()
    checkLink.mockResolvedValue({ ok: false, reason: 'web_risk', threats: ['MALWARE'] })
    res = await patch({ destination: 'https://example.net/' })
    expect([res.statusCode, parse(res).error]).toEqual([422, 'link_refused'])
    expect(links.update).not.toHaveBeenCalled()
    checkLink.mockClear()
    links.update.mockResolvedValue({ ok: true, link: view('abc') })
    await patch({ disabled: true })
    expect(checkLink).not.toHaveBeenCalled()
  })

  it('rejects bad create requests', async () => {
    const { links, call } = setup()
    const post = (body: unknown) => call('POST', '/api/links', { body })
    let res = await post({ destination: 'https://example.org', code: 'admin' })
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_code'])
    res = await post({ destination: 'ftp://x' })
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_destination'])
    expect(parse(res).message).toBe('Destination must be an http(s) URL.')
    res = await post({ destination: 'https://example.org', owner: 'x' })
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_request'])
    res = await post(undefined)
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_request'])
    expect(links.create).not.toHaveBeenCalled()
    links.create.mockResolvedValue({ ok: false, reason: 'code_taken' })
    res = await post({ destination: 'https://example.org' })
    expect([res.statusCode, parse(res).error]).toEqual([409, 'code_taken'])
    links.create.mockResolvedValue({ ok: false, reason: 'code_generation_failed' })
    res = await post({ destination: 'https://example.org' })
    expect([res.statusCode, parse(res).error]).toEqual([503, 'code_generation_failed'])
  })

  it('patches links and maps failures', async () => {
    const { links, call } = setup()
    const patch = (body: unknown) => call('PATCH', '/api/links/abc', { body })
    let res = await patch({})
    expect(parse(res).error).toBe('invalid_request')
    res = await patch({ status: 'removed' })
    expect(parse(res).error).toBe('invalid_request')
    res = await patch({ destination: 'https://example.com/x' })
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_destination'])
    res = await patch({ status: 'disabled' })
    expect([res.statusCode, parse(res).error]).toEqual([400, 'invalid_request'])
    expect(links.update).not.toHaveBeenCalled()
    links.update.mockResolvedValue({ ok: true, link: view('abc') })
    res = await patch({ disabled: true })
    expect(res.statusCode).toBe(200)
    expect(links.update).toHaveBeenCalledWith(
      'abc',
      { disabled: true },
      ['1234567890', 'sub-1', 'seed-script'],
      NOW,
    )
    links.update.mockResolvedValue({ ok: false, reason: 'link_removed' })
    res = await patch({ disabled: false })
    expect([res.statusCode, parse(res).error]).toEqual([409, 'link_removed'])
    links.update.mockResolvedValue({ ok: false, reason: 'not_found' })
    res = await patch({ disabled: false })
    expect([res.statusCode, parse(res).error]).toEqual([404, 'not_found'])
  })

  it('refuses writes without a Google account ID', async () => {
    const { links, call } = setup()
    const unapproved = { claims: { ...claims, googleSub: null } }
    const writes = [
      await call('POST', '/api/links', { ...unapproved, body: { destination: 'https://x.org' } }),
      await call('PATCH', '/api/links/abc', { ...unapproved, body: { disabled: true } }),
      await call('DELETE', '/api/links/abc', unapproved),
    ]
    for (const res of writes) {
      expect([res.statusCode, parse(res).error]).toEqual([403, 'not_approved'])
    }
    expect(links.create).not.toHaveBeenCalled()
    expect(links.update).not.toHaveBeenCalled()
    expect(links.remove).not.toHaveBeenCalled()
    links.get.mockResolvedValue(view('abc'))
    expect((await call('GET', '/api/links/abc', unapproved)).statusCode).toBe(200)
  })

  it('gets and removes links by normalized code', async () => {
    const { links, call } = setup()
    links.get.mockResolvedValue(view('abc'))
    await call('GET', '/api/links/ABC')
    expect(links.get).toHaveBeenCalledWith('abc')
    links.get.mockClear()
    const res = await call('GET', '/api/links/a.b')
    expect(res.statusCode).toBe(404)
    expect(links.get).not.toHaveBeenCalled()
    links.remove.mockResolvedValue({ ok: true, link: view('abc') })
    await call('DELETE', '/api/links/abc')
    expect(links.remove).toHaveBeenCalledWith('abc', NOW)
  })

  it('reads stats for the default and a bad range', async () => {
    const { readDays, call } = setup()
    const res = await call('GET', '/api/links/abc/stats')
    expect(res.statusCode).toBe(200)
    expect(readDays).toHaveBeenCalledWith('abc', '2026-11-03', '2026-12-02')
    readDays.mockClear()
    const bad = await call('GET', '/api/links/abc/stats', { query: { from: 'x' } })
    expect([bad.statusCode, parse(bad).error]).toEqual([400, 'invalid_range'])
    expect(readDays).not.toHaveBeenCalled()
  })

  it('answers 405 and 404 for other routes', async () => {
    const { call } = setup()
    expect((await call('PUT', '/api/links')).statusCode).toBe(405)
    expect((await call('GET', '/api/nope')).statusCode).toBe(404)
  })
})
