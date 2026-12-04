import { describe, expect, it } from 'vitest'
import { CSRF_HEADER as SERVER_CSRF_HEADER } from '../functions/app/http.js'
import { CSRF_HEADER, api, sha256Hex, type FetchLike } from '../app/src/api.js'
import { parseRoute } from '../app/src/route.js'

const EMPTY_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

function fake(statuses: number[]) {
  const calls: { input: string; init: RequestInit }[] = []
  const fetchFn: FetchLike = (input, init) => {
    calls.push({ input, init })
    return Promise.resolve(new Response(null, { status: statuses[calls.length - 1] ?? 200 }))
  }
  return { calls, fetchFn }
}

describe('api', () => {
  it('hashes the empty string and matches the server header name', async () => {
    expect(await sha256Hex('')).toBe(EMPTY_HASH)
    expect(CSRF_HEADER).toBe(SERVER_CSRF_HEADER)
  })

  it('sends no extra headers on GET', async () => {
    const { calls, fetchFn } = fake([200])
    await api('/api/links', {}, fetchFn)
    expect(calls).toHaveLength(1)
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers[CSRF_HEADER]).toBeUndefined()
    expect(headers['x-amz-content-sha256']).toBeUndefined()
  })

  it('sends csrf, content type and body hash on POST', async () => {
    const { calls, fetchFn } = fake([200])
    await api('/api/links', { method: 'POST', body: { a: 1 } }, fetchFn)
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers[CSRF_HEADER]).toBe('1')
    expect(headers['content-type']).toBe('application/json')
    expect(headers['x-amz-content-sha256']).toBe(await sha256Hex('{"a":1}'))
    expect(calls[0]!.init.body).toBe('{"a":1}')
  })

  it('sends the empty hash and no content type on DELETE without body', async () => {
    const { calls, fetchFn } = fake([204])
    await api('/api/links/x', { method: 'DELETE' }, fetchFn)
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers['x-amz-content-sha256']).toBe(EMPTY_HASH)
    expect(headers['content-type']).toBeUndefined()
  })

  it('reads no body from a 204 labelled as JSON', async () => {
    const fetchFn: FetchLike = () =>
      Promise.resolve(
        new Response(null, { status: 204, headers: { 'content-type': 'application/json' } }),
      )
    const res = await api('/api/admin/messages/x', { method: 'DELETE' }, fetchFn)
    expect(res).toEqual({ status: 204, body: undefined })
  })

  it('refreshes once on 401 and retries', async () => {
    const { calls, fetchFn } = fake([401, 204, 200])
    const res = await api('/api/links', {}, fetchFn)
    expect(res.status).toBe(200)
    expect(calls.map((c) => [c.init.method, c.input])).toEqual([
      ['GET', '/api/links'],
      ['POST', '/api/auth/refresh'],
      ['GET', '/api/links'],
    ])
  })

  it('returns the original 401 when refresh answers 401', async () => {
    const { calls, fetchFn } = fake([401, 401])
    expect((await api('/api/links', {}, fetchFn)).status).toBe(401)
    expect(calls).toHaveLength(2)
  })

  it('returns the refresh response when refresh errors', async () => {
    const { calls, fetchFn } = fake([401, 500])
    expect((await api('/api/links', {}, fetchFn)).status).toBe(500)
    expect(calls).toHaveLength(2)
  })

  it('returns status 0 when fetch rejects', async () => {
    const fetchFn: FetchLike = () => Promise.reject(new TypeError('Failed to fetch'))
    expect(await api('/api/links', {}, fetchFn)).toEqual({ status: 0, body: undefined })
  })

  it('returns status 0 when a JSON body does not parse', async () => {
    const fetchFn: FetchLike = () =>
      Promise.resolve(
        new Response('{', { status: 200, headers: { 'content-type': 'application/json' } }),
      )
    expect(await api('/api/links', {}, fetchFn)).toEqual({ status: 0, body: undefined })
  })

  it('returns 503 when refresh is unavailable', async () => {
    const { calls, fetchFn } = fake([401, 503])
    expect((await api('/api/links', {}, fetchFn)).status).toBe(503)
    expect(calls).toHaveLength(2)
  })

  it('passes the abort signal to fetch', async () => {
    const { calls, fetchFn } = fake([200])
    const controller = new AbortController()
    await api('/api/links', { signal: controller.signal }, fetchFn)
    expect(calls[0]!.init.signal).toBe(controller.signal)
  })

  it('returns status 0 when the fetch is aborted', async () => {
    const controller = new AbortController()
    const fetchFn: FetchLike = (_input, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        )
      })
    const pending = api('/api/links', { signal: controller.signal }, fetchFn)
    controller.abort()
    expect(await pending).toEqual({ status: 0, body: undefined })
  })

  it('does not refresh for auth paths', async () => {
    const { calls, fetchFn } = fake([401])
    expect((await api('/api/auth/refresh', { method: 'POST' }, fetchFn)).status).toBe(401)
    expect(calls).toHaveLength(1)
  })
})

describe('parseRoute', () => {
  it('maps hashes to routes', () => {
    expect(parseRoute('')).toEqual({ name: 'list' })
    expect(parseRoute('#/')).toEqual({ name: 'list' })
    expect(parseRoute('#/new')).toEqual({ name: 'new' })
    expect(parseRoute('#/invites')).toEqual({ name: 'invites' })
    expect(parseRoute('#/account')).toEqual({ name: 'account' })
    expect(parseRoute('#/invites/x')).toEqual({ name: 'list' })
    expect(parseRoute('#/links/abc')).toEqual({ name: 'edit', code: 'abc' })
    expect(parseRoute('#/links/abc/stats')).toEqual({ name: 'stats', code: 'abc' })
    expect(parseRoute('#/zzz')).toEqual({ name: 'list' })
    expect(parseRoute('#/links/a%2Fb')).toEqual({ name: 'edit', code: 'a/b' })
    expect(parseRoute('#/links/%E0%A4%A')).toEqual({ name: 'list' })
    expect(parseRoute('#/blocklist')).toEqual({ name: 'blocklist', tab: 'active' })
    expect(parseRoute('#/admin/links')).toEqual({ name: 'adminLinks' })
    expect(parseRoute('#/admin/blocks')).toEqual({ name: 'adminBlocks' })
    expect(parseRoute('#/admin/requests')).toEqual({ name: 'adminRequests', state: 'pending' })
    expect(parseRoute('#/admin/requests/rejected')).toEqual({
      name: 'adminRequests',
      state: 'rejected',
    })
    expect(parseRoute('#/admin/members')).toEqual({ name: 'adminMembers', status: 'active' })
    expect(parseRoute('#/admin/members/status/blocked')).toEqual({
      name: 'adminMembers',
      status: 'blocked',
    })
    expect(parseRoute('#/admin/members/123456')).toEqual({
      name: 'adminMember',
      sub: '123456',
      tab: 'links',
    })
    expect(parseRoute('#/admin/members/abc')).toEqual({ name: 'list' })
    expect(parseRoute('#/admin/members/status/x')).toEqual({ name: 'list' })
    expect(parseRoute('#/admin/nope')).toEqual({ name: 'list' })
  })
})
