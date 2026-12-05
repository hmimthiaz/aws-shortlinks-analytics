export type MeState = 'member' | 'stranger' | 'pending' | 'rejected' | 'blocked' | 'deleted'

interface MeSettings {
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
  joinedAt?: string
  invites?: { pending: number; available: number }
  invitesOpen?: boolean
  requestsOpen: boolean
  contactForm: boolean
  // Sent to members only.
  settings?: MeSettings
  linksToday?: number
  pendingRequests?: number
  unreadMessages?: number
  adminSetup?: true
  mcp?: { connectionsPerMember: number; published: boolean }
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

// Member pages only render for members, whose body always carries settings.
const NO_SETTINGS: MeSettings = {
  timeZone: 'UTC',
  linksPerUserPerDay: 0,
  openInvitesPerMember: 0,
  inviteExpiryDays: 0,
  deletedLinkRecoveryDays: 0,
  deletedAccountRecoveryDays: 0,
  editCooldownHours: 0,
  recheckIntervalDays: 0,
  maxRedirectHops: 0,
  pendingRequestDays: 0,
  rejectionCooldownDays: 0,
}

export function memberSettings(me: Me): MeSettings {
  return me.settings ?? NO_SETTINGS
}

function validSettings(value: unknown, required: boolean): boolean {
  if (value === undefined) return !required
  if (typeof value !== 'object' || value === null) return false
  const s = value as Record<string, unknown>
  return typeof s.timeZone === 'string' && SETTINGS_NUMBERS.every((k) => typeof s[k] === 'number')
}

function optionalNumber(value: unknown): boolean {
  return value === undefined || typeof value === 'number'
}

function validMcp(value: unknown): boolean {
  if (value === undefined) return true
  if (typeof value !== 'object' || value === null) return false
  const mcp = value as Record<string, unknown>
  return (
    typeof mcp.connectionsPerMember === 'number' &&
    (mcp.published === undefined || typeof mcp.published === 'boolean')
  )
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
    (b.contactForm !== undefined && typeof b.contactForm !== 'boolean') ||
    !validSettings(b.settings, b.state === 'member') ||
    !validMcp(b.mcp) ||
    !optionalNumber(b.linksToday) ||
    !optionalNumber(b.pendingRequests) ||
    !optionalNumber(b.unreadMessages) ||
    !optionalText(b.name) ||
    !optionalText(b.picture) ||
    !optionalText(b.joinedAt)
  )
    return undefined
  const mcp = b.mcp as Record<string, unknown> | undefined
  return {
    ...b,
    contactForm: b.contactForm === true,
    ...(mcp ? { mcp: { ...mcp, published: mcp.published === true } } : {}),
  } as unknown as Me
}
