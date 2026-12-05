import { promises as dnsPromises } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import type { FetcherInput, FetcherOutput } from '../../src/check/fetcher-contract.js'
import { parseDestination } from '../../src/shared/destination.js'
import { isPublicAddress } from './ip-policy.js'

export interface Answer {
  address: string
  family: 4 | 6
}

export interface HopRequest {
  url: URL
  address: string
  family: 4 | 6
  userAgent: string
  timeoutMs: number
}

export interface FollowDeps {
  resolve: (host: string) => Promise<Answer[]>
  request: (hop: HopRequest) => Promise<{ status: number; location?: string }>
  now: () => number
}

const ALLOWED_PORTS = new Set(['', '80', '443'])
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

async function resolveWithin(
  host: string,
  resolve: FollowDeps['resolve'],
  ms: number,
): Promise<Answer[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('DNS lookup exceeded the budget')), ms)
  })
  try {
    return await Promise.race([resolve(host), deadline])
  } finally {
    clearTimeout(timer)
  }
}

export async function follow(input: FetcherInput, deps: FollowDeps): Promise<FetcherOutput> {
  const { domain, maxHops, fetchTimeoutMs, budgetMs } = input
  const userAgent = `${domain}-link-check/1.0 (+https://${domain}/)`
  const started = deps.now()
  const addresses: string[] = []
  let current = input.url

  for (let hop = 0; ; hop++) {
    let url: URL
    try {
      url = new URL(parseDestination(current, domain))
    } catch {
      return { outcome: 'refused', addresses, reason: 'hop_not_allowed' }
    }
    if (!ALLOWED_PORTS.has(url.port)) {
      return { outcome: 'refused', addresses, reason: 'hop_not_allowed' }
    }
    addresses.push(url.href)

    const left = budgetMs - (deps.now() - started)
    if (left <= 0) return { outcome: 'unreachable', addresses }

    const host = url.hostname.replace(/^\[(.*)\]$/, '$1')
    const literal = isIP(host)
    let answers: Answer[]
    if (literal === 4 || literal === 6) {
      answers = [{ address: host, family: literal }]
    } else {
      try {
        answers = await resolveWithin(host, deps.resolve, left)
      } catch {
        return { outcome: 'unreachable', addresses }
      }
    }

    if (answers.some((a) => !isPublicAddress(a.address))) {
      return { outcome: 'refused', addresses, reason: 'private_address' }
    }
    const target = answers.find((a) => a.family === 4) ?? answers[0]
    if (!target) return { outcome: 'unreachable', addresses }

    const leftAfterDns = budgetMs - (deps.now() - started)
    if (leftAfterDns <= 0) return { outcome: 'unreachable', addresses }

    let response: { status: number; location?: string }
    try {
      response = await deps.request({
        url,
        address: target.address,
        family: target.family,
        userAgent,
        timeoutMs: Math.min(fetchTimeoutMs, leftAfterDns),
      })
    } catch {
      return { outcome: 'unreachable', addresses }
    }

    if (!REDIRECT_STATUSES.has(response.status) || response.location === undefined) {
      return { outcome: 'reached', addresses }
    }
    if (hop === maxHops) {
      return { outcome: 'refused', addresses, reason: 'too_many_redirects' }
    }
    try {
      current = new URL(response.location, url).href
    } catch {
      return { outcome: 'refused', addresses, reason: 'hop_not_allowed' }
    }
  }
}

export function pinnedLookup(address: string, family: 4 | 6): LookupFunction {
  return (_hostname, options, cb) => {
    if (options.all) cb(null, [{ address, family }])
    else cb(null, address, family)
  }
}

export function liveRequest(hop: HopRequest): Promise<{ status: number; location?: string }> {
  const { url, address, family, userAgent, timeoutMs } = hop
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1')
  const mod = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = mod.request({
      protocol: url.protocol,
      hostname: host,
      port: url.port || undefined,
      path: url.pathname + url.search,
      method: 'GET',
      headers: { 'user-agent': userAgent, accept: '*/*' },
      agent: false,
      lookup: pinnedLookup(address, family),
      signal: AbortSignal.timeout(timeoutMs),
    })
    req.on('response', (res) => {
      resolve({
        status: res.statusCode ?? 0,
        location: typeof res.headers.location === 'string' ? res.headers.location : undefined,
      })
      res.destroy()
      req.destroy()
    })
    req.on('error', reject)
    req.end()
  })
}

async function liveResolve(host: string): Promise<Answer[]> {
  const answers = await dnsPromises.lookup(host, { all: true, verbatim: true })
  return answers.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }))
}

export function liveFollowDeps(): FollowDeps {
  return { resolve: liveResolve, request: liveRequest, now: Date.now }
}
