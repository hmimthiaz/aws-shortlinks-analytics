import type { SafetyHold } from '../shared/link-state.js'
import type { BlocklistMatcher } from './blocklist.js'
import { FetcherUnavailableError, type FetchUrl } from './invoke-fetcher.js'
import type { CheckQuota, Pool, Reservation } from './quota.js'
import { chainEntry, urlKey, type UrlKey } from './url-key.js'
import type { WebRisk } from './web-risk.js'

export type Refusal =
  'blocklist' | 'web_risk' | 'hop_not_allowed' | 'too_many_redirects' | 'private_address'

export type CheckResult =
  | { ok: true; reached: boolean; addresses: string[]; chain: string[] }
  | { ok: false; reason: Refusal; entryId?: string; threats?: string[] }
  | { ok: false; reason: 'check_unavailable' | 'daily_limit' | 'check_busy' }

export interface CheckInput {
  url: string
  pool: Pool
  googleSub?: string
}

export type LinkChecker = (input: CheckInput) => Promise<CheckResult>

export interface CheckerDeps {
  domain: string
  limits: { maxRedirectHops: number; fetchTimeoutMs: number; checkBudgetMs: number }
  fetch: FetchUrl
  blocklist: BlocklistMatcher
  webRisk: WebRisk
  quota: CheckQuota
}

type Failure = Exclude<CheckResult, { ok: true }>

function defined<T>(value: T | undefined): value is T {
  return value !== undefined
}

export function createLinkChecker(deps: CheckerDeps): LinkChecker {
  const { domain, limits, fetch, blocklist, webRisk, quota } = deps
  const reserved = limits.maxRedirectHops + 1

  async function runChecks(url: string, onLookup: () => void): Promise<CheckResult> {
    const fetched = await fetch({
      url,
      domain,
      maxHops: limits.maxRedirectHops,
      fetchTimeoutMs: limits.fetchTimeoutMs,
      budgetMs: limits.checkBudgetMs - 1000,
    })
    if (fetched.outcome === 'refused') {
      return { ok: false, reason: fetched.reason ?? 'hop_not_allowed' }
    }
    const addresses = fetched.addresses
    const keys: UrlKey[] = addresses.map(urlKey).filter(defined)
    const entry = await blocklist.match(keys)
    if (entry !== undefined) return { ok: false, reason: 'blocklist', entryId: entry.entryId }

    const distinct = [...new Set(addresses.map((address) => new URL(address).href))].slice(
      0,
      reserved,
    )
    const results = await Promise.all(
      distinct.map((address) => {
        onLookup()
        return webRisk.lookup(address)
      }),
    )
    const threats = new Set<string>()
    for (const result of results) {
      if (!result.ok) return { ok: false, reason: 'check_unavailable' }
      for (const threat of result.threats) threats.add(threat)
    }
    if (threats.size > 0) return { ok: false, reason: 'web_risk', threats: [...threats] }
    return {
      ok: true,
      reached: fetched.outcome === 'reached',
      addresses,
      chain: addresses.map(chainEntry).filter(defined),
    }
  }

  return async ({ url, pool, googleSub }) => {
    let lease: { googleSub: string; token: string } | undefined
    if (pool === 'member') {
      if (googleSub === undefined) throw new Error('googleSub is required for the member pool')
      const token = await quota.acquireLease(googleSub)
      if (token === undefined) return { ok: false, reason: 'check_busy' }
      lease = { googleSub, token }
    }
    let reservation: Reservation | undefined
    let lookups = 0
    try {
      const reserve = await quota.reserve({ pool, googleSub, calls: reserved })
      if (!reserve.ok) return { ok: false, reason: 'daily_limit' }
      reservation = reserve.reservation
      return await runChecks(url, () => {
        lookups += 1
      })
    } catch (error) {
      if (error instanceof FetcherUnavailableError)
        return { ok: false, reason: 'check_unavailable' }
      throw error
    } finally {
      if (reservation !== undefined) await quota.refund(reservation, reserved - lookups)
      if (lease !== undefined) await quota.releaseLease(lease.googleSub, lease.token)
    }
  }
}

const HOP_MESSAGE = 'The link redirects to an address that is not allowed.'

function refusalMessage(reason: Refusal, domain: string, maxRedirectHops: number): string {
  switch (reason) {
    case 'blocklist':
      return `This address is blocked on ${domain}.`
    case 'web_risk':
      return 'Google Web Risk lists this address as unsafe.'
    case 'hop_not_allowed':
    case 'private_address':
      return HOP_MESSAGE
    case 'too_many_redirects':
      return `The link redirects more than ${maxRedirectHops} times.`
  }
}

export function checkError(
  result: Failure,
  domain: string,
  maxRedirectHops: number,
): { status: number; error: string; message: string } {
  switch (result.reason) {
    case 'check_unavailable':
      return {
        status: 503,
        error: 'check_unavailable',
        message: "Couldn't check this link right now. Try again.",
      }
    case 'daily_limit':
      return {
        status: 429,
        error: 'daily_limit',
        message: 'Daily limit reached. Try again tomorrow.',
      }
    case 'check_busy':
      return {
        status: 429,
        error: 'check_busy',
        message: 'Another link check is running. Try again in a moment.',
      }
    default:
      return {
        status: 422,
        error: 'link_refused',
        message: refusalMessage(result.reason, domain, maxRedirectHops),
      }
  }
}

export function safetyHold(
  result: Extract<CheckResult, { reason: Refusal }>,
  at: string,
  domain: string,
  maxRedirectHops: number,
): SafetyHold {
  switch (result.reason) {
    case 'blocklist':
      return {
        source: 'blocklist',
        entryId: result.entryId ?? '',
        at,
        notice: `This link was disabled because its address is on the ${domain} blocklist.`,
      }
    case 'web_risk':
      return {
        source: 'webrisk',
        threats: result.threats ?? [],
        at,
        notice: 'This link was disabled because Google Web Risk lists its address as unsafe.',
      }
    default:
      return {
        source: 'admin-check',
        reason: result.reason,
        at,
        notice: `This link was disabled by a safety check: ${refusalMessage(result.reason, domain, maxRedirectHops)}`,
      }
  }
}
