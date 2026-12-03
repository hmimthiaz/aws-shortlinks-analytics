import { isIP } from 'node:net'
import { parse } from 'tldts'
import { hostKey, urlKey } from './url-key.js'

export const ENTRY_KINDS = ['domain', 'address'] as const
export type EntryKind = (typeof ENTRY_KINDS)[number]
export const ENTRY_TYPES = ['shortener', 'phishing', 'malware', 'spam', 'other'] as const
export type EntryType = (typeof ENTRY_TYPES)[number]

export interface EntryInput {
  kind: EntryKind
  value: string
  confirmPrivateSuffix?: boolean
}

export type EntryError = 'invalid_entry' | 'public_suffix' | 'own_domain' | 'confirm_private_suffix'

export type EntryRule =
  | { ok: true; kind: EntryKind; value: string; privateSuffix: boolean }
  | { ok: false; error: EntryError; message: string }

const DOMAIN_HINT = 'Enter a host name such as example.com.'
const ADDRESS_HINT = 'Enter an http(s) address such as https://example.com/page.'

function refuse(error: EntryError, message: string): EntryRule {
  return { ok: false, error, message }
}

function accept(kind: EntryKind, value: string, privateSuffix: boolean): EntryRule {
  return { ok: true, kind, value, privateSuffix }
}

function isOwnDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain)
}

function parseDomain(raw: string, domain: string, confirm: boolean | undefined): EntryRule {
  const value = raw.trim()
  const host = hostKey(value)
  if (host === undefined) return refuse('invalid_entry', DOMAIN_HINT)
  const isV6 = isIP(host) === 6
  if (!isV6 && (value.includes('/') || value.includes(':'))) {
    return refuse('invalid_entry', DOMAIN_HINT)
  }
  if (isIP(host) !== 0) return accept('domain', host, false)
  const r = parse(host, { allowPrivateDomains: true })
  if (r.publicSuffix === host && r.isIcann) {
    return refuse('public_suffix', `${host} is a public suffix and cannot be blocked.`)
  }
  if (isOwnDomain(host, domain) || domain.endsWith('.' + host)) {
    return refuse('own_domain', `${domain} and its subdomains cannot be blocked.`)
  }
  if (r.publicSuffix === host && r.isPrivate) {
    if (confirm !== true) {
      return refuse(
        'confirm_private_suffix',
        `${host} is a shared platform suffix: every site under it would be blocked. Confirm to add it.`,
      )
    }
    return accept('domain', host, true)
  }
  if (!host.includes('.')) return refuse('invalid_entry', DOMAIN_HINT)
  return accept('domain', host, false)
}

function parseAddress(raw: string, domain: string): EntryRule {
  let v = raw.trim()
  const invalid = refuse('invalid_entry', ADDRESS_HINT)
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) && !/^https?:\/\//i.test(v)) return invalid
  if (!/^https?:\/\//i.test(v)) v = `https://${v}`
  const key = urlKey(v)
  if (key === undefined) return invalid
  if (!key.host.includes('.') && isIP(key.host) === 0) return invalid
  if (isOwnDomain(key.host, domain)) {
    return refuse('own_domain', `${domain} and its subdomains cannot be blocked.`)
  }
  const r = parse(key.host, { allowPrivateDomains: true })
  if (r.publicSuffix === key.host && r.isIcann) {
    return refuse('public_suffix', `${key.host} is a public suffix and cannot be blocked.`)
  }
  return accept('address', key.bareHost + key.path, false)
}

export function parseEntry(input: EntryInput, domain: string): EntryRule {
  return input.kind === 'domain'
    ? parseDomain(input.value, domain, input.confirmPrivateSuffix)
    : parseAddress(input.value, domain)
}
