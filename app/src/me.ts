export type MeState = 'member' | 'stranger' | 'pending' | 'rejected' | 'blocked' | 'deleted'

export interface Me {
  email: string
  googleSub: string
  state: MeState
  isAdmin: boolean
  domain: string
  contactEmail: string
  requestReasonMaxChars: number
  retryAfter?: string
  restoreUntil?: string
  invites?: { pending: number; available: number }
  invitesOpen?: boolean
  requestsOpen: boolean
  adminSetup?: true
}

const STATES = new Set(['member', 'stranger', 'pending', 'rejected', 'blocked', 'deleted'])

export function parseMe(body: unknown): Me | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const b = body as Record<string, unknown>
  if (
    typeof b.email !== 'string' ||
    typeof b.googleSub !== 'string' ||
    typeof b.state !== 'string' ||
    !STATES.has(b.state) ||
    typeof b.isAdmin !== 'boolean' ||
    typeof b.domain !== 'string' ||
    typeof b.contactEmail !== 'string' ||
    typeof b.requestReasonMaxChars !== 'number' ||
    typeof b.requestsOpen !== 'boolean'
  )
    return undefined
  return b as unknown as Me
}
