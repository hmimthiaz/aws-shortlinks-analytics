import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRecaptcha, type PostFn } from '../src/check/recaptcha.js'

const TOKEN = 'secret-token-value'
const KEY = 'secret-api-key'

function json(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
}

function good(overrides: Record<string, unknown> = {}, score: number | null = 0.7) {
  return {
    tokenProperties: { valid: true, action: 'contact', hostname: 'example.com', ...overrides },
    riskAnalysis: score === null ? {} : { score },
  }
}

function make(
  fetchFn: PostFn,
  apiKey: () => Promise<string> = () => Promise.resolve(KEY),
  timeoutMs?: number,
) {
  return createRecaptcha({
    projectId: 'my proj',
    siteKey: 'site-key',
    minScore: 0.5,
    hostname: 'example.com',
    apiKey,
    fetchFn,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('createRecaptcha', () => {
  it('accepts a good token and sends the documented request', async () => {
    const fetchFn = vi.fn<PostFn>().mockResolvedValue(json(good()))
    const result = await make(fetchFn).assess(TOKEN)
    expect(result).toEqual({ ok: true, score: 0.7 })
    const [url, init] = fetchFn.mock.calls[0]!
    expect(url).toBe(
      `https://recaptchaenterprise.googleapis.com/v1/projects/my%20proj/assessments?key=${KEY}`,
    )
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ 'content-type': 'application/json' })
    expect(JSON.parse(init.body)).toEqual({
      event: { token: TOKEN, siteKey: 'site-key', expectedAction: 'contact' },
    })
  })

  it.each([
    ['invalid token', good({ valid: false, invalidReason: 'EXPIRED' })],
    ['wrong action', good({ action: 'login' })],
    ['wrong hostname', good({ hostname: 'evil.com' })],
    ['low score', good({}, 0.3)],
    ['missing score', good({}, null)],
  ])('rejects: %s', async (_name, body) => {
    const fetchFn = vi.fn<PostFn>().mockResolvedValue(json(body))
    expect(await make(fetchFn).assess(TOKEN)).toEqual({ ok: false, reason: 'rejected' })
  })

  it.each([
    ['500', () => Promise.resolve(json({}, 500))],
    ['403', () => Promise.resolve(json({}, 403))],
    ['empty object', () => Promise.resolve(json({}))],
    ['not JSON', () => Promise.resolve(json('nope'))],
    ['fetch throws', () => Promise.reject(new TypeError('network'))],
  ])('is unavailable: %s', async (_name, impl) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetchFn = vi.fn<PostFn>().mockImplementation(impl)
    expect(await make(fetchFn).assess(TOKEN)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('is unavailable when the call outlasts the timeout', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetchFn: PostFn = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(init.signal.reason as Error)
        })
      })
    expect(await make(fetchFn, undefined, 20).assess(TOKEN)).toEqual({
      ok: false,
      reason: 'unavailable',
    })
  })

  it('is unavailable when the key loader rejects', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetchFn = vi.fn<PostFn>()
    const result = await make(fetchFn, () => Promise.reject(new Error('denied'))).assess(TOKEN)
    expect(result).toEqual({ ok: false, reason: 'unavailable' })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('never logs the token or the key', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await make(vi.fn<PostFn>().mockResolvedValue(json({}, 500))).assess(TOKEN)
    await make(vi.fn<PostFn>().mockResolvedValue(json('nope'))).assess(TOKEN)
    await make(vi.fn<PostFn>().mockRejectedValue(new Error(`${TOKEN} ${KEY}`))).assess(TOKEN)
    expect(spy).toHaveBeenCalledTimes(3)
    const logged = JSON.stringify(spy.mock.calls)
    expect(logged).not.toContain(TOKEN)
    expect(logged).not.toContain(KEY)
  })
})
