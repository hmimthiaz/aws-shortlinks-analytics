import { z } from 'zod'
import type { BlocklistStore } from '../../src/check/blocklist.js'
import type { LinkChecker } from '../../src/check/check-link.js'
import type { BlockedList } from '../../src/shared/blocked-codes.js'
import type { InviteEmailCap } from '../../src/mail/invite-email-cap.js'
import type { LoadAddressKey } from '../../src/shared/address-key.js'
import type { Mailer } from '../../src/shared/mailer.js'
import { isValidCode, normalizeCode } from '../../src/shared/link-code.js'
import { contactFormPublished, type RuntimeSettings } from '../../src/shared/settings.js'
import { createAccountRoutes } from './account-routes.js'
import type { Actor } from './actor.js'
import { blocklistRoutes } from './blocklist-routes.js'
import { createConnectRoutes } from './connect-routes.js'
import type { GrantStore } from './grant-store.js'
import type { DocSend } from './dynamo.js'
import { errorResult, json, type Result } from './http.js'
import { adminEmailMatches, type AdminIdentity, type IdClaims } from './id-token.js'
import type { StartJob } from './jobs-client.js'
import { decodeAllLinksCursor, encodeAllLinksCursor, type AllLinksPageKey } from './index-cursor.js'
import { createLinkActions, type ActionResult } from './link-actions.js'
import { ALL_LINK_FILTERS, type LinkStore } from './link-store.js'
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
import type { ReadDays } from './stats-reader.js'

export interface ApiDeps {
  links: LinkStore
  quota: MemberQuota
  readDays: ReadDays
  checkLink: LinkChecker
  blocklist: BlocklistStore
  blockedCodes: BlockedList
  startJob: StartJob
  requests: RequestStore
  messages: MessageStore
  invites: InviteStore
  members: MemberStore
  // Table and client for the member transactions (block, unblock).
  tableName: string
  send: DocSend
  // The MCP table (pending sign-in requests); present only when MCP is deployed.
  mcpTableName?: string
  grants?: GrantStore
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

const LINK_PATH = /^\/api\/links\/([^/]+)$/
const LINK_ACTION_PATH = /^\/api\/links\/([^/]+)\/(stats|restore)$/
const ADMIN_LINKS_PATH = '/api/admin/links'
const RESTORE_PATH = '/api/account/restore'

const notFound = (): Result => errorResult(404, 'not_found')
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

export function createApi(deps: ApiDeps): (req: ApiRequest) => Promise<Result> {
  const { links, members } = deps
  const actions = createLinkActions(deps)
  const reply = (r: ActionResult): Result => json(r.status, r.body)

  const allListQuery = z.object({
    status: z.enum(ALL_LINK_FILTERS).optional(),
    q: qParam.optional(),
    cursor: z.string().optional(),
  })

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
      const view = actions.present(link)
      const owner = link.ownerId === undefined ? undefined : profiles.get(link.ownerId)
      return owner ? { ...view, owner } : view
    })
    return json(200, {
      items,
      nextCursor: result.nextKey ? encodeAllLinksCursor(result.nextKey) : null,
    })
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
      ...(settings.mcp && actor.state === 'member'
        ? {
            mcp: {
              connectionsPerMember: limits.mcpConnectionsPerMember,
              published: settings.mcp.published,
            },
          }
        : {}),
    })
  }

  const linkRoutes: Routes = async (req) => {
    if (req.path !== '/api/links' && !req.path.startsWith('/api/links/')) return undefined
    if (req.path === '/api/links') {
      if (req.method === 'GET') return reply(await actions.listOwn(req.actor, req.query))
      return req.method === 'POST'
        ? reply(await actions.create(req.actor, req.body))
        : methodNotAllowed()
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
    const link = await actions.visibleLink(code, req.actor)
    if (!link) return notFound()
    if (action === 'stats') return reply(await actions.stats(code, req.query))
    if (action === 'restore') return reply(await actions.restore(code, link, req.actor))
    if (req.method === 'GET') return reply(actions.show(link))
    return reply(
      req.method === 'PATCH'
        ? await actions.patch(code, link, req.actor, req.body)
        : await actions.softDelete(code, link, req.actor),
    )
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
  const { mcp } = deps.settings
  if (mcp && deps.mcpTableName && deps.grants) {
    groups.unshift(
      createConnectRoutes({
        settings: { ...deps.settings, mcp },
        members,
        grants: deps.grants,
        tableName: deps.tableName,
        mcpTableName: deps.mcpTableName,
        send: deps.send,
        now: deps.now,
      }),
    )
  }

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
