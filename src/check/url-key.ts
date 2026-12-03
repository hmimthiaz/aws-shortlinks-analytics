import { isIP } from 'node:net'
import { domainToASCII } from 'node:url'

export interface UrlKey {
  host: string
  bareHost: string
  path: string
}

const DOMAIN_NAME = /^(?=.{1,253}$)[a-z0-9_-]{1,63}(\.[a-z0-9_-]{1,63})*$/
const UNRESERVED = /[A-Za-z0-9\-._~]/

function ipv6Key(text: string): string | undefined {
  const v6 = text.startsWith('[') && text.endsWith(']') ? text.slice(1, -1) : text
  if (isIP(v6) !== 6) return undefined
  try {
    return new URL(`http://[${v6}]/`).hostname.slice(1, -1)
  } catch {
    return undefined
  }
}

export function hostKey(host: string): string | undefined {
  const t = host.trim().replace(/\.$/, '')
  if ((t.startsWith('[') && t.endsWith(']')) || isIP(t) === 6) return ipv6Key(t)
  const a = domainToASCII(t)
  if (a === '') return undefined
  if (isIP(a) === 4) return a
  return DOMAIN_NAME.test(a) ? a : undefined
}

function normalisePath(p: string): string {
  return p
    .replace(/%([0-9A-Fa-f]{2})/g, (escape: string, hex: string) => {
      const char = String.fromCharCode(parseInt(hex, 16))
      return UNRESERVED.test(char) ? char : escape.toUpperCase()
    })
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '')
}

function parseHttp(url: string): URL | undefined {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : undefined
  } catch {
    return undefined
  }
}

export function urlKey(url: string): UrlKey | undefined {
  const u = parseHttp(url)
  if (!u) return undefined
  const host = hostKey(u.hostname)
  if (host === undefined) return undefined
  return { host, bareHost: host.replace(/^www\./, ''), path: normalisePath(u.pathname) }
}

export function chainEntry(url: string): string | undefined {
  const u = parseHttp(url)
  if (!u) return undefined
  return u.hostname.replace(/\.$/, '') + u.pathname
}

export function chainKey(entry: string): UrlKey | undefined {
  return urlKey('http://' + entry)
}

// Keys for a stored link: its destination and every address in its redirect chain.
export function linkUrlKeys(destination: string | undefined, chain: string[] = []): UrlKey[] {
  const keys = [destination === undefined ? undefined : urlKey(destination), ...chain.map(chainKey)]
  return keys.filter((key): key is UrlKey => key !== undefined)
}

export function matchesDomain(value: string, key: UrlKey): boolean {
  if (isIP(value) !== 0) return key.host === value
  return key.host === value || key.host.endsWith('.' + value)
}

export function matchesAddress(value: string, key: UrlKey): boolean {
  const slash = value.indexOf('/')
  const h = slash === -1 ? value : value.slice(0, slash)
  const p = slash === -1 ? '' : value.slice(slash)
  return key.bareHost === h && (p === '' || key.path === p || key.path.startsWith(p + '/'))
}
