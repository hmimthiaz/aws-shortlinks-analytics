export interface InviteView {
  inviteId: string
  email?: string
  state: string
  sentAt: string
  expiresAt: string
  acceptedBy?: string
}

export function shortUrl(code: string, hostname: string): string {
  const labels = hostname.split('.')
  return `https://${labels.slice(1).join('.')}/${code}`
}

const ERROR_TEXTS: Record<string, string> = {
  code_taken: 'That code is taken (codes are never reused).',
  code_generation_failed: 'Could not create a code. Try again.',
  link_removed: 'This link was deleted.',
  not_found: 'Link not found.',
  unavailable: 'Temporarily unavailable. Try again in a minute.',
  invalid_cursor: 'The list changed. Reload the page.',
  cannot_request: "You can't send a request now.",
  cannot_restore: "This account can't be restored.",
  link_not_deleted: 'This link is not deleted.',
  already_member: "You're already a member.",
  request_not_pending: 'This request was already decided or has expired.',
  blocked: 'This person is blocked.',
  already_blocked: 'Already blocked.',
  not_blocked: 'Not blocked.',
  already_deleted: 'Already deleted.',
  no_safety_hold: 'This link has no safety hold.',
}

const MESSAGE_CODES = new Set([
  'invalid_destination',
  'invalid_code',
  'link_refused',
  'link_limit',
  'edit_cooldown',
  'link_locked',
  'cannot_invite',
  'no_invites_left',
  'invites_off',
  'mail_failed',
  'invite_not_open',
  'invite_invalid',
  'restore_expired',
  'link_deleted',
  'cannot_target_self',
  'check_unavailable',
  'daily_limit',
  'check_busy',
  'invalid_entry',
  'public_suffix',
  'own_domain',
  'confirm_private_suffix',
  'entry_exists',
  'entry_not_draft',
  'entry_active',
  'preview_pending',
  'blocklist_hold',
  'owner_disabled',
  'request_changed',
])

export function errorText(body: unknown): string {
  const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  const code = typeof fields.error === 'string' ? fields.error : ''
  const message = typeof fields.message === 'string' && fields.message ? fields.message : ''
  if (MESSAGE_CODES.has(code)) return message || 'Something went wrong.'
  if (code === 'invalid_request' || code === 'invalid_range') return message || 'Check the form.'
  return ERROR_TEXTS[code] ?? 'Something went wrong.'
}

export function statsQuery(from: string, to: string): string {
  const params = new URLSearchParams()
  if (from) params.set('from', from)
  if (to) params.set('to', to)
  const text = params.toString()
  return text ? `?${text}` : ''
}

export function linkStateLabel(link: {
  status: string
  ownerDisabled?: boolean
  adminDisabled?: boolean
  safetyDisabled?: { notice: string }
  deletedAt?: string
}): string {
  if (link.deletedAt) return 'Deleted'
  if (link.safetyDisabled) return `Disabled for safety: ${link.safetyDisabled.notice}`
  if (link.adminDisabled) return 'Disabled by the admin'
  if (link.status === 'removed') return 'Removed'
  if (link.ownerDisabled) return 'Disabled'
  return 'Active'
}

export function isLocked(link: { adminDisabled?: boolean; safetyDisabled?: unknown }): boolean {
  return Boolean(link.adminDisabled || link.safetyDisabled)
}

export function invitesSummary(c: { pending: number; available: number }): string {
  return `Invites: ${c.pending} pending, ${c.available} available`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function zoneParts(iso: string, options: Intl.DateTimeFormatOptions, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, ...options }).formatToParts(
    new Date(iso),
  )
  return (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? ''
}

export function formatDate(iso: string, timeZone: string): string {
  const part = zoneParts(iso, { day: 'numeric', month: 'numeric', year: 'numeric' }, timeZone)
  return `${Number(part('day'))} ${MONTHS[Number(part('month')) - 1] ?? ''} ${part('year')}`
}

export function formatDateTime(iso: string, timeZone: string): string {
  const part = zoneParts(
    iso,
    {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    },
    timeZone,
  )
  return `${formatDate(iso, timeZone)}, ${part('hour')}:${part('minute')} ${part('timeZoneName')}`
}

export function countText(n: number, one: string, many: string): string {
  return `Showing ${n} ${n === 1 ? one : many}`
}
