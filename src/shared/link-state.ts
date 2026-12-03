import type { LinkItem } from './link-item.js'

export type SafetyHold = (
  | { source: 'blocklist'; entryId: string }
  | { source: 'webrisk'; threats: string[] }
  | { source: 'admin-check'; reason: string }
) & { at: string; notice: string }

export interface LinkFlags {
  ownerDisabled?: true
  adminDisabled?: true
  safetyDisabled?: SafetyHold
  deletedAt?: string
  purging?: true
}

export const FLAG_NAMES = [
  'ownerDisabled',
  'adminDisabled',
  'safetyDisabled',
  'deletedAt',
  'purging',
] as const

export type FlagName = (typeof FLAG_NAMES)[number]

export type OwnerState = 'active' | 'blocked' | 'deleted' | 'unknown'

export type LinkOutcome =
  | { kind: 'redirect'; location: string }
  | { kind: 'not_found' }
  | { kind: 'disabled' }
  | { kind: 'removed' }

export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

export function hasFlags(link: LinkFlags): boolean {
  return FLAG_NAMES.some((name) => link[name] !== undefined)
}

export function flagsOf(link: LinkItem): LinkFlags {
  if (!hasFlags(link)) return link.status === 'disabled' ? { ownerDisabled: true } : {}
  const present = FLAG_NAMES.filter((name) => link[name] !== undefined)
  return Object.fromEntries(present.map((name) => [name, link[name]]))
}

export function deriveStatus(flags: LinkFlags): 'active' | 'disabled' {
  return hasFlags(flags) ? 'disabled' : 'active'
}

export function linkOutcome(link: LinkItem | null, owner: OwnerState): LinkOutcome {
  if (link === null) return { kind: 'not_found' }
  if (link.status === 'removed') return { kind: 'removed' }
  const flags = flagsOf(link)
  if (
    flags.deletedAt !== undefined ||
    flags.purging !== undefined ||
    flags.adminDisabled !== undefined ||
    flags.safetyDisabled !== undefined ||
    owner === 'blocked' ||
    owner === 'deleted'
  ) {
    return { kind: 'removed' }
  }
  if (flags.ownerDisabled !== undefined) return { kind: 'disabled' }
  if (link.status !== 'active') return { kind: 'removed' }
  if (link.destination !== undefined && isHttpUrl(link.destination)) {
    return { kind: 'redirect', location: link.destination }
  }
  return { kind: 'removed' }
}
