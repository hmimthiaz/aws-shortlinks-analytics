import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { inviteEmailCap } from '../../src/mail/invite-email-cap.js'
import { inviteMessage } from '../../src/mail/templates.js'
import { addressDigest, type LoadAddressKey } from '../../src/shared/address-key.js'
import { emailDomain, normaliseEmail } from '../../src/shared/email.js'
import { errorName } from '../../src/shared/error-name.js'
import type { Mailer } from '../../src/shared/mailer.js'
import { inviteIndexKey } from '../../src/shared/table-keys.js'
import type { Actor } from './actor.js'
import type { ApiDeps, ApiRequest, Routes } from './api.js'
import { errorResult, json, type Result } from './http.js'
import { decodeIndexCursor, encodeIndexCursor } from './index-cursor.js'
import type { InviteItem, InviteStore } from './invite-store.js'
import type { MemberStore } from './member-store.js'
import { claimProfile } from './profile-refresh.js'

export type InviteDeps = Pick<
  ApiDeps,
  'settings' | 'now' | 'randomToken' | 'admin' | 'tableName' | 'send' | 'inviteCap' | 'members'
> & {
  invites: InviteStore
  mailer: Mailer
  loadAddressKey: LoadAddressKey
}

type InviteSettings = Pick<ApiDeps['settings'], 'limits'>

export function inviteSlots(settings: InviteSettings, actor: Actor): number {
  return settings.limits.openInvitesPerMember + (actor.member?.extraInvites ?? 0)
}

function invitesOff(settings: InviteSettings, actor: Actor): boolean {
  return actor.member?.invitesOff !== undefined || inviteSlots(settings, actor) === 0
}

export function invitesOpen(settings: ApiDeps['settings'], actor: Actor): boolean {
  return (
    settings.invitesEnabled &&
    settings.emailsEnabled &&
    (actor.isAdmin || !invitesOff(settings, actor))
  )
}

const body = z.strictObject({ email: z.email().max(254) })
const acceptBody = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })

export const ACCEPT_PATH = '/api/invites/accept'

const methodNotAllowed = (): Result => errorResult(405, 'method_not_allowed')
const invitesOffResult = (): Result => errorResult(403, 'invites_off', 'Invites are switched off.')
const cannotInvite = (): Result =>
  errorResult(409, 'cannot_invite', "We can't invite this address.")

const inviteInvalid = (): Result =>
  errorResult(
    409,
    'invite_invalid',
    "This invite can't be used. Ask the person who invited you for a new one.",
  )
const alreadyMember = (): Result => errorResult(409, 'already_member', "You're already a member.")

function defaultToken(): string {
  return randomBytes(32).toString('base64url')
}

function normalised(email: string): string | undefined {
  try {
    return normaliseEmail(email)
  } catch {
    return undefined
  }
}

function inviteIdOf(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('base64url')
}

// Gmail addresses carry no hosted domain; any other domain must be the Workspace one.
function identityMatches(invite: InviteItem, claims: Actor['claims']): boolean {
  if (!claims.emailVerified || invite.email === undefined) return false
  if (normaliseEmail(claims.email) !== invite.email) return false
  const domain = emailDomain(invite.email)
  return domain === 'gmail.com' || claims.hd === domain
}

export function inviteView(invite: InviteItem, now: number) {
  const expired = invite.state === 'open' && invite.expiresAt <= now
  return {
    inviteId: invite.inviteId,
    ...(invite.sentTo === undefined ? {} : { email: invite.sentTo }),
    state: expired ? 'expired' : invite.state,
    sentAt: invite.sentAt,
    expiresAt: new Date(invite.expiresAt).toISOString(),
    ...(invite.acceptedBy === undefined ? {} : { acceptedBy: invite.acceptedBy }),
  }
}

type InviteView = ReturnType<typeof inviteView>

type AcceptedProfile = { email: string; name?: string } | { name: string }

// One profile read per page; accepted rows can then name the person who joined. Admins see the
// email and name; a member sees only the name of an active member, never the email.
export async function withAcceptedProfiles(
  views: InviteView[],
  members: Pick<MemberStore, 'profiles'>,
  audience: 'admin' | 'member',
): Promise<(InviteView & { acceptedByProfile?: AcceptedProfile })[]> {
  const subs = [...new Set(views.flatMap((view) => (view.acceptedBy ? [view.acceptedBy] : [])))]
  if (subs.length === 0) return views
  const found = await members.profiles(subs)
  return views.map((view) => {
    const profile = view.acceptedBy === undefined ? undefined : found.get(view.acceptedBy)
    if (!profile) return view
    const { email, name, status } = profile
    if (audience === 'member') {
      return status === 'active' && name !== undefined
        ? { ...view, acceptedByProfile: { name } }
        : view
    }
    return { ...view, acceptedByProfile: name === undefined ? { email } : { email, name } }
  })
}

// A member never receives another person's Google account ID.
function withoutAcceptedBy<T extends { acceptedBy?: string }>(view: T): T {
  const copy = { ...view }
  delete copy.acceptedBy
  return copy
}

export function createInviteRoutes(deps: InviteDeps): Routes {
  const { invites, settings } = deps
  const newToken = deps.randomToken ?? defaultToken
  const cap = deps.inviteCap ?? inviteEmailCap(deps.tableName, deps.send, settings)

  async function list(req: ApiRequest): Promise<Result> {
    const { actor } = req
    let startKey
    if (req.query.cursor) {
      startKey = decodeIndexCursor(req.query.cursor)
      if (!startKey || startKey.gsi1pk !== inviteIndexKey(actor.googleSub, '', '').gsi1pk) {
        return errorResult(400, 'invalid_cursor')
      }
    }
    const now = deps.now()
    const page = await invites.listByInviter(actor.googleSub, startKey)
    const items = await withAcceptedProfiles(
      page.invites.map((invite) => inviteView(invite, now)),
      deps.members,
      'member',
    )
    return json(200, {
      items: actor.isAdmin ? items : items.map(withoutAcceptedBy),
      nextCursor: page.nextKey ? encodeIndexCursor(page.nextKey) : null,
      invites: actor.isAdmin
        ? null
        : await invites.counts(actor.googleSub, inviteSlots(settings, actor), now),
      invitesOpen: invitesOpen(settings, actor),
    })
  }

  async function send(req: ApiRequest): Promise<Result> {
    const { actor } = req
    if (!settings.invitesEnabled || !settings.emailsEnabled) return invitesOffResult()
    if (!actor.isAdmin && invitesOff(settings, actor)) return invitesOffResult()
    const parsed = body.safeParse(req.body)
    if (!parsed.success) return errorResult(400, 'invalid_request')
    const sentTo = parsed.data.email.trim()
    const emailNorm = normalised(sentTo)
    if (emailNorm === undefined) return errorResult(400, 'invalid_request')
    if (emailNorm === actor.emailNorm) return errorResult(409, 'cannot_invite')
    const now = deps.now()
    if (!(await cap.reserve(now))) {
      return errorResult(429, 'daily_limit', 'Daily limit reached. Try again tomorrow.')
    }
    const token = newToken()
    const inviteId = inviteIdOf(token)
    const result = await invites.send({
      inviterSub: actor.googleSub,
      isAdmin: actor.isAdmin,
      slots: inviteSlots(settings, actor),
      inviteId,
      emailNorm,
      sentTo,
      addr: addressDigest(await deps.loadAddressKey(), emailNorm),
      now,
    })
    if (!result.ok) {
      await cap.refund(now)
      switch (result.reason) {
        case 'no_slot':
          return errorResult(
            409,
            'no_invites_left',
            'You have no invites left. One frees up when an invite is accepted or expires.',
          )
        case 'inviter_not_allowed':
          return invitesOffResult()
        case 'already_member':
          return errorResult(409, 'already_member', 'This person is already a member.')
        default:
          return cannotInvite()
      }
    }
    const message = inviteMessage(
      {
        to: sentTo,
        inviterEmail: actor.claims.email,
        ...(actor.claims.name === undefined ? {} : { inviterName: actor.claims.name }),
        byAdmin: actor.isAdmin,
        inviterSub: actor.isAdmin ? undefined : actor.googleSub,
        link: `${settings.appOrigin}/#/invite/${token}`,
      },
      settings,
      now,
    )
    try {
      await deps.mailer.send(message)
    } catch (error) {
      console.error('Invite mail failed', { error: errorName(error) })
      await invites.withdraw(inviteId)
      await cap.refund(now)
      return errorResult(503, 'mail_failed', "Couldn't send the invite. Try again.")
    }
    return json(201, { invite: inviteView(result.invite, now) })
  }

  async function accept(req: ApiRequest): Promise<Result> {
    const { actor } = req
    if (actor.state === 'member' || actor.state === 'deleted') return alreadyMember()
    if (actor.state === 'blocked') return inviteInvalid()
    const parsed = acceptBody.safeParse(req.body)
    if (!parsed.success) return errorResult(400, 'invalid_request')
    if (!actor.claims.emailVerified) return inviteInvalid()
    const invite = await invites.get(inviteIdOf(parsed.data.token))
    const now = deps.now()
    if (!invite || invite.state !== 'open' || invite.expiresAt <= now) return inviteInvalid()
    if (!identityMatches(invite, actor.claims)) return inviteInvalid()
    const member = {
      googleSub: actor.googleSub,
      email: actor.claims.email,
      emailNorm: actor.emailNorm,
      ...claimProfile(actor.claims),
    }
    const result = await invites.accept(
      invite,
      member,
      now,
      invite.inviterSub !== deps.admin.googleSub,
    )
    if (result.ok) return json(200, { state: 'member' })
    return result.reason === 'already_member' ? alreadyMember() : inviteInvalid()
  }

  return async (req) => {
    if (req.path === ACCEPT_PATH) return req.method === 'POST' ? accept(req) : methodNotAllowed()
    if (req.path !== '/api/invites') return undefined
    if (req.method === 'GET') return list(req)
    return req.method === 'POST' ? send(req) : methodNotAllowed()
  }
}
