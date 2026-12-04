import { z } from 'zod'
import { firstMatch, type BlocklistStore } from '../../src/check/blocklist.js'
import { checkError, type CheckResult, type LinkChecker } from '../../src/check/check-link.js'
import { linkUrlKeys } from '../../src/check/url-key.js'
import type { InviteEmailCap } from '../../src/mail/invite-email-cap.js'
import type { LoadAddressKey } from '../../src/shared/address-key.js'
import { DestinationError, parseDestination } from '../../src/shared/destination.js'
import type { Mailer } from '../../src/shared/mailer.js'
import { isValidCode, isValidCustomCode, normalizeCode } from '../../src/shared/link-code.js'
import { contactFormPublished, type RuntimeSettings } from '../../src/shared/settings.js'
import { linkIndexKey } from '../../src/shared/table-keys.js'
import { DAY_MS, HOUR_MS } from '../../src/shared/time.js'
import { createAccountRoutes } from './account-routes.js'
import type { Actor } from './actor.js'
import { blocklistRoutes } from './blocklist-routes.js'
import type { DocSend } from './dynamo.js'
import { errorResult, json, type Result } from './http.js'
import { adminEmailMatches, type AdminIdentity, type IdClaims } from './id-token.js'
import type { StartJob } from './jobs-client.js'
import {
  decodeAllLinksCursor,
  decodeIndexCursor,
  encodeAllLinksCursor,
  encodeIndexCursor,
  type AllLinksPageKey,
  type IndexPageKey,
} from './index-cursor.js'
import {
  ALL_LINK_FILTERS,
  LINK_FILTERS,
  type LinkPatch,
  type LinkStore,
  type LinkView,
  type MemberGuard,
  type UpdateResult,
} from './link-store.js'
import { qParam } from './list-query.js'
import type { MemberQuota } from './member-quota.js'
import { linksToday } from './member-activity.js'
import type { MemberStore } from './member-store.js'
import { ACCEPT_PATH, createInviteRoutes, inviteSlots, invitesOpen } from './invite-routes.js'
import type { InviteStore } from './invite-store.js'
import { createMessageRoutes } from './message-routes.js'
import type { MessageStore } from './message-store.js'
import { createRequestRoutes } from './request-routes.js'
import type { RequestStore } from './request-store.js'
import { parseRange, summarize, type ReadDays } from './stats-reader.js'

export interface ApiDeps {
  links: LinkStore
  quota: MemberQuota
  readDays: ReadDays
  checkLink: LinkChecker
  blocklist: BlocklistStore
  startJob: StartJob
  requests: RequestStore
  messages: MessageStore
  invites: InviteStore
  members: MemberStore
  // Table and client for the member transactions (block, unblock).
  tableName: string
  send: DocSend
  mailer: Mailer
  loadAddressKey: LoadAddressKey
  admin: AdminIdentity
  settings: RuntimeSettings
  domain: string
  maxRedirectHops: number
  timeZone: string
  now: () => number
  randomToken?: () => string
  inviteCap?: InviteEmailCap
}

export interface ApiRequest {
  method: string
  path: string
  query: Record<string, string | undefined>
  body: unknown
  claims: IdClaims
  actor: Actor
}

// Answers undefined when the path is not one of the group's.
export type Routes = (req: ApiRequest) => Promise<Result | undefined>

const BLOCKLIST_MATCH_MESSAGE =
  'This link matches a blocklist entry. Remove or re-enable it from the blocklist entry.'

const CODE_MESSAGE =
  'Use 3-50 lowercase letters or digits, single - or _ between them, not a reserved word.'

const createBody = z.strictObject({
  destination: z.string().max(4096),
  code: z.string().max(100).optional(),
})

const patchBody = z
  .strictObject({
    destination: z.string().max(4096).optional(),
    disabled: z.boolean().optional(),
    clearSafety: z.literal(true).optional(),
  })
  .refine((value) => Object.keys(value).length > 0)
  .refine((value) => value.clearSafety === undefined || Object.keys(value).length === 1)

const LINK_PATH = /^\/api\/links\/([^/]+)$/
const LINK_ACTION_PATH = /^\/api\/links\/([^/]+)\/(stats|restore)$/
const ADMIN_LINKS_PATH = '/api/admin/links'
const RESTORE_PATH = '/api/account/restore'
// Owners counted as the admin's own: links the seed script still writes.
const SEED_OWNER = 'seed-script'

const notFound = (): Result => errorResult(404, 'not_found')
const invalidRequest = (): Result => errorResult(400, 'invalid_request')
const methodNotAllowed = (): Result => errorResult(405, 'method_not_allowed')
const notApproved = (): Result => errorResult(403, 'not_approved')

function pathCode(segment: string): string | undefined {
  let decoded: string
  try {
    decoded = decodeURIComponent(segment)
  } catch {
    return undefined
  }
  const code = normalizeCode(decoded)
  return isValidCode(code) ? code : undefined
}

function checkDestination(value: string, domain: string): Result | string {
  try {
    return parseDestination(value, domain)
  } catch (error) {
    if (error instanceof DestinationError) {
      return errorResult(400, 'invalid_destination', error.message)
    }
    throw error
  }
}

function refused(result: Exclude<CheckResult, { ok: true }>, deps: ApiDeps): Result {
  const e = checkError(result, deps.domain, deps.maxRedirectHops)
  return errorResult(e.status, e.error, e.message)
}

const isLocked = (link: LinkView): boolean =>
  link.safetyDisabled !== undefined || link.adminDisabled !== undefined

export function createApi(deps: ApiDeps): (req: ApiRequest) => Promise<Result> {
  const { links, members, settings } = deps
  const { limits } = settings
  const nowIso = (): string => new Date(deps.now()).toISOString()
  const linkDeleted = (): Result => errorResult(409, 'link_deleted', 'Restore this link first.')
  const linkLocked = (): Result =>
    errorResult(
      409,
      'link_locked',
      `This link was disabled by ${settings.domain}. Contact ${settings.contactEmail}.`,
    )

  function present(link: LinkView): LinkView {
    if (link.deletedAt === undefined) return link
    const until = Date.parse(link.deletedAt) + limits.deletedLinkRecoveryDays * DAY_MS
    return { ...link, restoreUntil: new Date(until).toISOString() }
  }

  function page<K>(
    result: { links: LinkView[]; nextKey?: K },
    encode: (key: K) => string,
    counts?: Record<string, number>,
  ): Result {
    return json(200, {
      items: result.links.map(present),
      nextCursor: result.nextKey ? encode(result.nextKey) : null,
      ...(counts ? { counts } : {}),
    })
  }

  const ownListQuery = z.object({
    status: z.enum(LINK_FILTERS).optional(),
    q: qParam.optional(),
    deleted: z.literal('1').optional(),
    cursor: z.string().optional(),
  })
  const allListQuery = ownListQuery
    .omit({ deleted: true })
    .extend({ status: z.enum(ALL_LINK_FILTERS).optional() })

  async function listAll(query: ApiRequest['query']): Promise<Result> {
    const parsed = allListQuery.safeParse(query)
    if (!parsed.success) return errorResult(400, 'invalid_request')
    const { cursor, status, q } = parsed.data
    let startKey: AllLinksPageKey | undefined
    if (cursor) {
      startKey = decodeAllLinksCursor(cursor)
      if (!startKey || startKey.gsi2pk !== 'LINK') return errorResult(400, 'invalid_cursor')
    }
    const result = await links.allLinks(
      { ...(status ? { status } : {}), ...(q ? { q } : {}) },
      startKey,
    )
    const ownerIds = [...new Set(result.links.flatMap((link) => link.ownerId ?? []))]
    let profiles: Awaited<ReturnType<MemberStore['profiles']>> = new Map()
    if (ownerIds.length > 0) profiles = await members.profiles(ownerIds)
    const items = result.links.map((link) => {
      const view = present(link)
      const owner = link.ownerId === undefined ? undefined : profiles.get(link.ownerId)
      return owner ? { ...view, owner } : view
    })
    return json(200, {
      items,
      nextCursor: result.nextKey ? encodeAllLinksCursor(result.nextKey) : null,
    })
  }

  async function listOwn(req: ApiRequest): Promise<Result> {
    const parsed = ownListQuery.safeParse(req.query)
    if (!parsed.success) return errorResult(400, 'invalid_request')
    const { cursor, status, q, deleted } = parsed.data
    const sub = req.actor.googleSub
    let startKey: IndexPageKey | undefined
    if (cursor) {
      startKey = decodeIndexCursor(cursor)
      if (!startKey || startKey.gsi1pk !== linkIndexKey(sub, '', '').gsi1pk) {
        return errorResult(400, 'invalid_cursor')
      }
    }
    const [result, counts] = await Promise.all([
      links.ownerLinks(
        sub,
        {
          ...(status ? { status } : {}),
          ...(q ? { q } : {}),
          ...(deleted ? { deleted: true } : {}),
        },
        startKey,
      ),
      startKey || q || status ? undefined : links.ownerCounts(sub),
    ])
    return page(result, encodeIndexCursor, counts)
  }

  // A link the actor may see: missing, another member's, or a tombstone answer undefined.
  async function visibleLink(code: string, actor: Actor): Promise<LinkView | undefined> {
    const link = await links.get(code)
    if (!link) return undefined
    if (actor.isAdmin) return link
    if (link.ownerId !== actor.googleSub || link.status === 'removed') return undefined
    return link
  }

  function cooldownUntil(link: LinkView): number | undefined {
    if (link.destinationEditedAt === undefined) return undefined
    const until = Date.parse(link.destinationEditedAt) + limits.editCooldownHours * HOUR_MS
    return until > deps.now() ? until : undefined
  }

  const cooldown = (until: number): Result =>
    errorResult(
      429,
      'edit_cooldown',
      `You can change this destination again after ${new Date(until).toISOString()}.`,
    )

  // Answers a refused write after re-reading the link.
  async function refusedWrite(
    code: string,
    req: ApiRequest,
    result: Exclude<UpdateResult, { ok: true }>,
    destinationChanged = false,
  ): Promise<Result> {
    if (result.reason === 'link_removed') {
      return req.actor.isAdmin ? errorResult(409, 'link_removed') : notFound()
    }
    const link = result.reason === 'conflict' ? await visibleLink(code, req.actor) : undefined
    if (!link) return notFound()
    if (link.deletedAt !== undefined) return linkDeleted()
    if (!req.actor.isAdmin && isLocked(link)) return linkLocked()
    const until = cooldownUntil(link)
    if (!req.actor.isAdmin && destinationChanged && until !== undefined) return cooldown(until)
    return errorResult(409, 'conflict')
  }

  async function create(req: ApiRequest): Promise<Result> {
    const { actor } = req
    const parsed = createBody.safeParse(req.body)
    if (!parsed.success) return invalidRequest()
    if (!actor.isAdmin && parsed.data.code !== undefined) return invalidRequest()
    const destination = checkDestination(parsed.data.destination, deps.domain)
    if (typeof destination !== 'string') return destination
    let code: string | undefined
    if (parsed.data.code !== undefined) {
      code = normalizeCode(parsed.data.code)
      if (!isValidCustomCode(code)) return errorResult(400, 'invalid_code', CODE_MESSAGE)
    }
    const ownerId = actor.googleSub
    const reservation = actor.isAdmin
      ? undefined
      : await deps.quota.reserveLink(ownerId, deps.now())
    if (reservation && !reservation.ok) {
      return errorResult(
        429,
        'link_limit',
        `You can create ${limits.linksPerUserPerDay} links a day. Try again tomorrow.`,
      )
    }
    let created = false
    try {
      const check = await deps.checkLink({ url: destination, pool: 'member', googleSub: ownerId })
      if (!check.ok) return refused(check, deps)
      const now = nowIso()
      const input = { destination, redirectChain: check.chain, lastCheckedAt: now, ownerId, now }
      const result = await links.create(code === undefined ? input : { ...input, code })
      if (!result.ok) {
        return result.reason === 'code_taken'
          ? errorResult(409, 'code_taken')
          : errorResult(503, 'code_generation_failed')
      }
      created = true
      return json(201, { link: present(result.link) })
    } finally {
      if (reservation?.ok && !created) await deps.quota.releaseLink(ownerId, reservation.date)
    }
  }

  async function clearSafety(code: string, link: LinkView, req: ApiRequest): Promise<Result> {
    if (link.safetyDisabled === undefined) return errorResult(409, 'no_safety_hold')
    if (link.safetyDisabled.source === 'blocklist') {
      return errorResult(409, 'blocklist_hold', 'Remove or re-enable it from the blocklist entry.')
    }
    const keys = linkUrlKeys(link.destination, link.redirectChain)
    if (firstMatch(await deps.blocklist.list(), keys) !== undefined) {
      return errorResult(409, 'blocklist_hold', BLOCKLIST_MATCH_MESSAGE)
    }
    const result = await links.clearSafety(code, link, nowIso())
    if (result.ok) return json(200, { link: present(result.link) })
    if (result.reason !== 'conflict') return refusedWrite(code, req, result)
    const current = await links.get(code)
    if (current?.safetyDisabled === undefined) return errorResult(409, 'no_safety_hold')
    return current.safetyDisabled.source === 'blocklist'
      ? errorResult(409, 'blocklist_hold', 'Remove or re-enable it from the blocklist entry.')
      : errorResult(409, 'conflict')
  }

  async function patch(code: string, link: LinkView, req: ApiRequest): Promise<Result> {
    const { actor } = req
    const parsed = patchBody.safeParse(req.body)
    if (!parsed.success) return invalidRequest()
    if (parsed.data.clearSafety !== undefined) {
      return actor.isAdmin ? clearSafety(code, link, req) : invalidRequest()
    }
    if (link.deletedAt !== undefined) return linkDeleted()
    if (!actor.isAdmin && isLocked(link)) return linkLocked()
    const owners = actor.isAdmin ? [actor.googleSub, SEED_OWNER] : [actor.googleSub]
    const ownerOnly = link.ownerDisabled !== undefined && link.adminDisabled === undefined
    if (parsed.data.disabled === false && ownerOnly && !owners.includes(link.ownerId ?? '')) {
      return errorResult(409, 'owner_disabled', 'The owner switched this link off.')
    }
    const change: LinkPatch = {}
    let guard: MemberGuard | undefined = actor.isAdmin ? undefined : { owner: actor.googleSub }
    if (parsed.data.destination !== undefined) {
      const destination = checkDestination(parsed.data.destination, deps.domain)
      if (typeof destination !== 'string') return destination
      if (guard) {
        const until = cooldownUntil(link)
        if (until !== undefined) return cooldown(until)
        const cutoffMs = deps.now() - limits.editCooldownHours * HOUR_MS
        guard = { ...guard, cutoff: new Date(cutoffMs).toISOString() }
      }
      const check = await deps.checkLink({
        url: destination,
        pool: 'member',
        googleSub: actor.googleSub,
      })
      if (!check.ok) return refused(check, deps)
      change.destination = destination
      change.redirectChain = check.chain
      change.lastCheckedAt = nowIso()
    }
    if (parsed.data.disabled !== undefined) change.disabled = parsed.data.disabled
    const result = guard
      ? await links.update(code, change, owners, nowIso(), guard)
      : await links.update(code, change, owners, nowIso())
    if (result.ok) return json(200, { link: present(result.link) })
    return refusedWrite(code, req, result, change.destination !== undefined)
  }

  async function softDelete(code: string, link: LinkView, req: ApiRequest): Promise<Result> {
    const { actor } = req
    if (link.deletedAt !== undefined) return linkDeleted()
    if (!actor.isAdmin && isLocked(link)) return linkLocked()
    const result = actor.isAdmin
      ? await links.softDelete(code, nowIso())
      : await links.softDelete(code, nowIso(), actor.googleSub)
    if (result.ok) return json(200, { link: present(result.link) })
    return refusedWrite(code, req, result)
  }

  async function restore(code: string, link: LinkView, req: ApiRequest): Promise<Result> {
    const { actor } = req
    if (link.deletedAt === undefined) return errorResult(409, 'link_not_deleted')
    const result = actor.isAdmin
      ? await links.restore(code, link, deps.now())
      : await links.restore(code, link, deps.now(), actor.googleSub)
    if (result.ok) return json(200, { link: present(result.link) })
    return errorResult(409, 'restore_expired', 'This link can no longer be restored.')
  }

  async function stats(code: string, query: ApiRequest['query']): Promise<Result> {
    const range = parseRange(query, deps.now(), deps.timeZone)
    if (!range.ok) return errorResult(400, 'invalid_range', range.message)
    const items = await deps.readDays(code, range.from, range.to)
    return json(200, summarize(code, range.from, range.to, items))
  }

  async function me(req: ApiRequest): Promise<Result> {
    const { claims, actor } = req
    const { settings } = deps
    const iso = (ms: number): string => new Date(ms).toISOString()
    const counts =
      actor.state === 'member' && !actor.isAdmin
        ? {
            invites: await deps.invites.counts(
              actor.googleSub,
              inviteSlots(settings, actor),
              deps.now(),
            ),
          }
        : {}
    const activity =
      actor.state === 'member' && !actor.isAdmin
        ? {
            linksToday: await linksToday(
              {
                tableName: deps.tableName,
                send: deps.send,
                timeZone: deps.timeZone,
                now: deps.now,
              },
              actor.googleSub,
            ),
          }
        : {}
    const pending = actor.isAdmin
      ? { pendingRequests: await deps.requests.countByState('pending', deps.now()) }
      : {}
    const unread = actor.isAdmin
      ? { unreadMessages: await deps.messages.countUnread(deps.now()) }
      : {}
    const { limits } = settings
    const adminSetup =
      adminEmailMatches(claims, deps.admin.email) && claims.googleSub !== deps.admin.googleSub
    return json(200, {
      email: claims.email,
      ...(claims.name === undefined ? {} : { name: claims.name }),
      ...(claims.picture === undefined ? {} : { picture: claims.picture }),
      googleSub: actor.googleSub,
      state: actor.state,
      isAdmin: actor.isAdmin,
      domain: settings.domain,
      contactEmail: settings.contactEmail,
      requestReasonMaxChars: settings.limits.requestReasonMaxChars,
      requestsOpen: settings.invitesEnabled,
      contactForm: contactFormPublished(settings),
      ...(actor.state === 'member'
        ? {
            settings: {
              timeZone: settings.timeZone,
              linksPerUserPerDay: limits.linksPerUserPerDay,
              openInvitesPerMember: limits.openInvitesPerMember,
              inviteExpiryDays: limits.inviteExpiryDays,
              deletedLinkRecoveryDays: limits.deletedLinkRecoveryDays,
              deletedAccountRecoveryDays: limits.deletedAccountRecoveryDays,
              editCooldownHours: limits.editCooldownHours,
              recheckIntervalDays: limits.recheckIntervalDays,
              maxRedirectHops: limits.maxRedirectHops,
              pendingRequestDays: limits.pendingRequestDays,
              rejectionCooldownDays: limits.rejectionCooldownDays,
            },
          }
        : {}),
      ...counts,
      ...activity,
      ...pending,
      ...unread,
      ...(actor.state === 'member' ? { invitesOpen: invitesOpen(settings, actor) } : {}),
      ...(actor.state === 'member' && actor.member ? { joinedAt: actor.member.joinedAt } : {}),
      ...(actor.retryAfter === undefined ? {} : { retryAfter: iso(actor.retryAfter) }),
      ...(actor.restoreUntil === undefined ? {} : { restoreUntil: iso(actor.restoreUntil) }),
      ...(adminSetup ? { adminSetup: true } : {}),
    })
  }

  const linkRoutes: Routes = async (req) => {
    if (req.path !== '/api/links' && !req.path.startsWith('/api/links/')) return undefined
    if (req.path === '/api/links') {
      if (req.method === 'GET') return listOwn(req)
      return req.method === 'POST' ? create(req) : methodNotAllowed()
    }
    const actionMatch = LINK_ACTION_PATH.exec(req.path)
    const linkMatch = actionMatch ?? LINK_PATH.exec(req.path)
    if (!linkMatch) return notFound()
    const action = actionMatch?.[2]
    const allowed =
      action === 'stats' ? ['GET'] : action === 'restore' ? ['POST'] : ['GET', 'PATCH', 'DELETE']
    if (!allowed.includes(req.method)) return methodNotAllowed()
    const code = pathCode(linkMatch[1] ?? '')
    if (!code) return notFound()
    const link = await visibleLink(code, req.actor)
    if (!link) return notFound()
    if (action === 'stats') return stats(code, req.query)
    if (action === 'restore') return restore(code, link, req)
    if (req.method === 'GET') return json(200, { link: present(link) })
    return req.method === 'PATCH' ? patch(code, link, req) : softDelete(code, link, req)
  }

  const requestRoutes = createRequestRoutes(deps)
  const inviteRoutes = createInviteRoutes(deps)
  const accountRoutes = createAccountRoutes(deps)
  const messageRoutes = createMessageRoutes(deps)

  const adminRoutes: Routes = async (req) => {
    if (req.path === ADMIN_LINKS_PATH) {
      return req.method === 'GET' ? listAll(req.query) : methodNotAllowed()
    }
    if (req.path === '/api/admin/requests' || req.path.startsWith('/api/admin/requests/')) {
      return requestRoutes(req)
    }
    if (req.path === '/api/admin/messages' || req.path.startsWith('/api/admin/messages/')) {
      return messageRoutes(req)
    }
    if (req.path === '/api/admin/blocklist' || req.path.startsWith('/api/admin/blocklist/')) {
      return blocklistRoutes(deps, req)
    }
    return undefined
  }

  const groups: Routes[] = [linkRoutes, inviteRoutes, accountRoutes, adminRoutes]

  return async (req) => {
    if (req.path === '/api/me') return req.method === 'GET' ? me(req) : methodNotAllowed()
    const adminPath = req.path === '/api/admin' || req.path.startsWith('/api/admin/')
    if (adminPath && !req.actor.isAdmin) return notFound()
    if (req.path === '/api/requests') return (await requestRoutes(req)) ?? notFound()
    if (req.path === ACCEPT_PATH) return (await inviteRoutes(req)) ?? notFound()
    if (req.path === RESTORE_PATH) return (await accountRoutes(req)) ?? notFound()
    if (req.actor.state !== 'member') return notApproved()
    for (const routes of groups) {
      const result = await routes(req)
      if (result) return result
    }
    return notFound()
  }
}
