import { describe, expect, it, vi } from 'vitest'
import type { BlocklistEntry } from '../src/check/blocklist.js'
import {
  checkError,
  createLinkChecker,
  safetyHold,
  type CheckResult,
  type Refusal,
} from '../src/check/check-link.js'
import type { FetcherOutput } from '../src/check/fetcher-contract.js'
import { FetcherUnavailableError, type FetchUrl } from '../src/check/invoke-fetcher.js'
import type { CheckQuota, Reservation, ReserveResult } from '../src/check/quota.js'
import type { UrlKey } from '../src/check/url-key.js'
import type { WebRiskResult } from '../src/check/web-risk.js'

const DOMAIN = 'example.com'
const LIMITS = { maxRedirectHops: 5, fetchTimeoutMs: 2000, checkBudgetMs: 8000 }
const MEMBER = '111'
const RESERVATION: Reservation = { date: '2026-12-03', pool: 'member', googleSub: MEMBER, calls: 6 }
const CLEAN: WebRiskResult = { ok: true, threats: [] }

function setup(
  fetched: FetcherOutput,
  options: {
    entry?: BlocklistEntry
    lookups?: WebRiskResult[]
    lease?: string | undefined
    reserve?: ReserveResult
  } = {},
) {
  const order: string[] = []
  const track =
    <R>(name: string, value: R) =>
    (): Promise<R> => {
      order.push(name)
      return Promise.resolve(value)
    }
  const fetch = vi.fn<FetchUrl>(track('fetch', fetched))
  const match = vi.fn<(keys: UrlKey[]) => Promise<BlocklistEntry | undefined>>(
    track('match', options.entry),
  )
  const queue = [...(options.lookups ?? [])]
  const lookup = vi.fn<(url: string) => Promise<WebRiskResult>>(() => {
    order.push('lookup')
    return Promise.resolve(queue.shift() ?? CLEAN)
  })
  const reserve = vi.fn<CheckQuota['reserve']>(
    track('reserve', options.reserve ?? { ok: true, reservation: RESERVATION }),
  )
  const refund = vi.fn<CheckQuota['refund']>(track('refund', undefined))
  const acquireLease = vi.fn<CheckQuota['acquireLease']>(
    track('lease', 'lease' in options ? options.lease : 'token-1'),
  )
  const releaseLease = vi.fn<CheckQuota['releaseLease']>(track('release', undefined))
  const check = createLinkChecker({
    domain: DOMAIN,
    limits: LIMITS,
    fetch,
    blocklist: { match },
    webRisk: { lookup },
    quota: { reserve, refund, acquireLease, releaseLease },
  })
  return { check, order, fetch, match, lookup, reserve, refund, acquireLease, releaseLease }
}

const member = { url: 'https://a.test/x?q=1', pool: 'member' as const, googleSub: MEMBER }

describe('createLinkChecker', () => {
  it('passes a reached chain after one lookup per distinct address', async () => {
    const s = setup({
      outcome: 'reached',
      addresses: ['https://a.test/x?q=1', 'https://www.a.test/x/', 'https://b.test/'],
    })
    const result = await s.check(member)
    expect(result).toEqual({
      ok: true,
      reached: true,
      addresses: ['https://a.test/x?q=1', 'https://www.a.test/x/', 'https://b.test/'],
      chain: ['a.test/x', 'www.a.test/x/', 'b.test/'],
    })
    expect(s.lookup).toHaveBeenCalledTimes(3)
    expect(s.lookup).toHaveBeenCalledWith('https://a.test/x?q=1')
    expect(s.reserve).toHaveBeenCalledWith({ pool: 'member', googleSub: MEMBER, calls: 6 })
    expect(s.refund).toHaveBeenCalledWith(RESERVATION, 3)
    expect(s.releaseLease).toHaveBeenCalledWith(MEMBER, 'token-1')
    expect(s.order).toEqual([
      'lease',
      'reserve',
      'fetch',
      'match',
      'lookup',
      'lookup',
      'lookup',
      'refund',
      'release',
    ])
    expect(s.fetch).toHaveBeenCalledWith({
      url: 'https://a.test/x?q=1',
      domain: DOMAIN,
      maxHops: 5,
      fetchTimeoutMs: 2000,
      budgetMs: 7000,
    })
  })

  it('allows an unreachable link after checking the collected address', async () => {
    const s = setup({ outcome: 'unreachable', addresses: ['https://a.test/'] })
    const result = await s.check(member)
    expect(result).toEqual({
      ok: true,
      reached: false,
      addresses: ['https://a.test/'],
      chain: ['a.test/'],
    })
    expect(s.lookup).toHaveBeenCalledTimes(1)
  })

  it('looks up each exact href once', async () => {
    const s = setup({
      outcome: 'reached',
      addresses: ['https://a.test/x', 'https://a.test/x', 'https://a.test/x?q=1'],
    })
    await s.check(member)
    expect(s.lookup.mock.calls.map(([url]) => url)).toEqual([
      'https://a.test/x',
      'https://a.test/x?q=1',
    ])
    expect(s.refund).toHaveBeenCalledWith(RESERVATION, 4)
  })

  it('returns a fetcher refusal without a lookup', async () => {
    const s = setup({
      outcome: 'refused',
      addresses: ['https://a.test/'],
      reason: 'too_many_redirects',
    })
    expect(await s.check(member)).toEqual({ ok: false, reason: 'too_many_redirects' })
    expect(s.lookup).not.toHaveBeenCalled()
    expect(s.refund).toHaveBeenCalledWith(RESERVATION, 6)
    expect(s.releaseLease).toHaveBeenCalledTimes(1)
  })

  it('refuses a blocklist hit with its entry id', async () => {
    const entry = { entryId: 'abcdefghijkl' } as BlocklistEntry
    const s = setup({ outcome: 'reached', addresses: ['https://a.test/'] }, { entry })
    expect(await s.check(member)).toEqual({
      ok: false,
      reason: 'blocklist',
      entryId: 'abcdefghijkl',
    })
    expect(s.match).toHaveBeenCalledWith([{ host: 'a.test', bareHost: 'a.test', path: '' }])
    expect(s.lookup).not.toHaveBeenCalled()
    expect(s.refund).toHaveBeenCalledWith(RESERVATION, 6)
  })

  it('answers check_unavailable when any lookup fails', async () => {
    const s = setup(
      { outcome: 'reached', addresses: ['https://a.test/', 'https://b.test/'] },
      { lookups: [CLEAN, { ok: false }] },
    )
    expect(await s.check(member)).toEqual({ ok: false, reason: 'check_unavailable' })
    expect(s.refund).toHaveBeenCalledWith(RESERVATION, 4)
  })

  it('answers check_unavailable when the fetcher cannot be invoked, refunding and releasing', async () => {
    const s = setup({ outcome: 'reached', addresses: [] })
    s.fetch.mockRejectedValueOnce(new FetcherUnavailableError())
    expect(await s.check(member)).toEqual({ ok: false, reason: 'check_unavailable' })
    expect(s.match).not.toHaveBeenCalled()
    expect(s.lookup).not.toHaveBeenCalled()
    expect(s.refund).toHaveBeenCalledWith(RESERVATION, 6)
    expect(s.releaseLease).toHaveBeenCalledWith(MEMBER, 'token-1')
  })

  it('rethrows other errors after refunding and releasing', async () => {
    const s = setup({ outcome: 'reached', addresses: [] })
    s.fetch.mockRejectedValueOnce(new Error('boom'))
    await expect(s.check(member)).rejects.toThrow('boom')
    expect(s.refund).toHaveBeenCalledWith(RESERVATION, 6)
    expect(s.releaseLease).toHaveBeenCalledWith(MEMBER, 'token-1')
  })

  it('refuses with the union of Web Risk threats', async () => {
    const s = setup(
      { outcome: 'reached', addresses: ['https://a.test/', 'https://b.test/'] },
      {
        lookups: [
          { ok: true, threats: ['MALWARE'] },
          { ok: true, threats: ['SOCIAL_ENGINEERING'] },
        ],
      },
    )
    expect(await s.check(member)).toEqual({
      ok: false,
      reason: 'web_risk',
      threats: ['MALWARE', 'SOCIAL_ENGINEERING'],
    })
  })

  it('answers check_busy when the lease is held, reserving nothing', async () => {
    const s = setup({ outcome: 'reached', addresses: [] }, { lease: undefined })
    expect(await s.check(member)).toEqual({ ok: false, reason: 'check_busy' })
    expect(s.reserve).not.toHaveBeenCalled()
    expect(s.refund).not.toHaveBeenCalled()
    expect(s.releaseLease).not.toHaveBeenCalled()
  })

  it('answers daily_limit and releases the lease', async () => {
    const s = setup(
      { outcome: 'reached', addresses: [] },
      { reserve: { ok: false, reason: 'daily_limit' } },
    )
    expect(await s.check(member)).toEqual({ ok: false, reason: 'daily_limit' })
    expect(s.fetch).not.toHaveBeenCalled()
    expect(s.refund).not.toHaveBeenCalled()
    expect(s.releaseLease).toHaveBeenCalledWith(MEMBER, 'token-1')
  })

  it('takes no lease for the recheck pool', async () => {
    const s = setup({ outcome: 'reached', addresses: ['https://a.test/'] })
    await s.check({ url: 'https://a.test/', pool: 'recheck' })
    expect(s.acquireLease).not.toHaveBeenCalled()
    expect(s.releaseLease).not.toHaveBeenCalled()
    expect(s.reserve).toHaveBeenCalledWith({ pool: 'recheck', googleSub: undefined, calls: 6 })
  })
})

describe('checkError', () => {
  const rows: [Exclude<CheckResult, { ok: true }>, number, string, string][] = [
    [
      { ok: false, reason: 'blocklist', entryId: 'abcdefghijkl' },
      422,
      'link_refused',
      'This address is blocked on example.com.',
    ],
    [
      { ok: false, reason: 'web_risk', threats: ['MALWARE'] },
      422,
      'link_refused',
      'Google Web Risk lists this address as unsafe.',
    ],
    [
      { ok: false, reason: 'hop_not_allowed' },
      422,
      'link_refused',
      'The link redirects to an address that is not allowed.',
    ],
    [
      { ok: false, reason: 'private_address' },
      422,
      'link_refused',
      'The link redirects to an address that is not allowed.',
    ],
    [
      { ok: false, reason: 'too_many_redirects' },
      422,
      'link_refused',
      'The link redirects more than 5 times.',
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
  ]

  it.each(rows)('maps %o', (result, status, error, message) => {
    expect(checkError(result, DOMAIN, 5)).toEqual({ status, error, message })
  })
})

describe('safetyHold', () => {
  const AT = '2026-12-03T10:00:00.000Z'

  it('holds a blocklist refusal with its entry id', () => {
    expect(
      safetyHold({ ok: false, reason: 'blocklist', entryId: 'abcdefghijkl' }, AT, DOMAIN, 5),
    ).toEqual({
      source: 'blocklist',
      entryId: 'abcdefghijkl',
      at: AT,
      notice: 'This link was disabled because its address is on the example.com blocklist.',
    })
  })

  it('holds a Web Risk refusal with its threats', () => {
    expect(
      safetyHold({ ok: false, reason: 'web_risk', threats: ['MALWARE'] }, AT, DOMAIN, 5),
    ).toEqual({
      source: 'webrisk',
      threats: ['MALWARE'],
      at: AT,
      notice: 'This link was disabled because Google Web Risk lists its address as unsafe.',
    })
  })

  const hops: [Refusal, string][] = [
    ['hop_not_allowed', 'The link redirects to an address that is not allowed.'],
    ['private_address', 'The link redirects to an address that is not allowed.'],
    ['too_many_redirects', 'The link redirects more than 5 times.'],
  ]

  it.each(hops)('holds %s as an admin check', (reason, message) => {
    expect(safetyHold({ ok: false, reason }, AT, DOMAIN, 5)).toEqual({
      source: 'admin-check',
      reason,
      at: AT,
      notice: `This link was disabled by a safety check: ${message}`,
    })
  })
})
