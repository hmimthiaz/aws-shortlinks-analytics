import type { LinkFlags } from './link-state.js'

export type LinkStatus = 'active' | 'disabled' | 'removed'

export interface LinkItem extends LinkFlags {
  pk: string
  sk: 'LINK'
  code: string
  status: LinkStatus
  createdAt: string
  updatedAt?: string
  destination?: string
  ownerId?: string
  disabledReason?: string
  redirectChain?: string[]
  lastCheckedAt?: string
  lastClickedOn?: string
  destinationEditedAt?: string
  gsi1pk?: string
  gsi1sk?: string
  search?: string
  gsi2pk?: string
  gsi2sk?: string
  clicks?: number
}

export function linkKey(code: string): { pk: string; sk: 'LINK' } {
  return { pk: `LINK#${code}`, sk: 'LINK' }
}
