export type MeState = 'member' | 'stranger' | 'pending' | 'rejected' | 'blocked' | 'deleted'

export interface MeSettings {
  timeZone: string
  linksPerUserPerDay: number
  openInvitesPerMember: number
  inviteExpiryDays: number
  deletedLinkRecoveryDays: number
  deletedAccountRecoveryDays: number
  editCooldownHours: number
  recheckIntervalDays: number
  maxRedirectHops: number
  pendingRequestDays: number
  rejectionCooldownDays: number
}

export interface Me {
  email: string
  name?: string
  picture?: string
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
  settings: MeSettings
  linksToday?: number
  pendingRequests?: number
  adminSetup?: true
}

const STATES = new Set(['member', 'stranger', 'pending', 'rejected', 'blocked', 'deleted'])

const SETTINGS_NUMBERS = [
  'linksPerUserPerDay',
  'openInvitesPerMember',
  'inviteExpiryDays',
  'deletedLinkRecoveryDays',
  'deletedAccountRecoveryDays',
  'editCooldownHours',
  'recheckIntervalDays',
  'maxRedirectHops',
  'pendingRequestDays',
  'rejectionCooldownDays',
]

function validSettings(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const s = value as Record<string, unknown>
  return typeof s.timeZone === 'string' && SETTINGS_NUMBERS.every((k) => typeof s[k] === 'number')
}

function optionalNumber(value: unknown): boolean {
  return value === undefined || typeof value === 'number'
}

function optionalText(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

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
    typeof b.requestsOpen !== 'boolean' ||
    !validSettings(b.settings) ||
    !optionalNumber(b.linksToday) ||
    !optionalNumber(b.pendingRequests) ||
    !optionalText(b.name) ||
    !optionalText(b.picture)
  )
    return undefined
  return b as unknown as Me
}
