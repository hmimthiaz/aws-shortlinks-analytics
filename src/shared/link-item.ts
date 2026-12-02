export type LinkStatus = 'active' | 'disabled' | 'removed'

export interface LinkItem {
  pk: string
  sk: 'LINK'
  code: string
  status: LinkStatus
  createdAt: string
  updatedAt?: string
  destination?: string
  ownerId?: string
  disabledReason?: string
}

export function linkKey(code: string): { pk: string; sk: 'LINK' } {
  return { pk: `LINK#${code}`, sk: 'LINK' }
}
