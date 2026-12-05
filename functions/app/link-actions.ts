import { z } from 'zod'
import { firstMatch, type BlocklistStore } from '../../src/check/blocklist.js'
import { checkError, type CheckResult, type LinkChecker } from '../../src/check/check-link.js'
import { linkUrlKeys } from '../../src/check/url-key.js'
import { DestinationError, parseDestination } from '../../src/shared/destination.js'
import { isBlockedCode, type BlockedList } from '../../src/shared/blocked-codes.js'
import {
  isValidCode,
  MAX_CODE_LENGTH,
  normalizeCode,
  RESERVED_CODES,
} from '../../src/shared/link-code.js'
import type { RuntimeSettings } from '../../src/shared/settings.js'
import { linkIndexKey } from '../../src/shared/table-keys.js'
import { DAY_MS, HOUR_MS } from '../../src/shared/time.js'
import { decodeIndexCursor, encodeIndexCursor, type IndexPageKey } from './index-cursor.js'
import {
  LINK_FILTERS,
  type LinkPatch,
  type LinkStore,
  type LinkView,
  type MemberGuard,
  type UpdateResult,
} from './link-store.js'
import { qParam } from './list-query.js'
import type { MemberQuota } from './member-quota.js'
import { parseRange, summarize, type ReadDays } from './stats-reader.js'

export interface LinkActor {
  googleSub: string
  isAdmin: boolean
}

export interface ActionResult {
  status: number
  body: Record<string, unknown>
}

export interface LinkActionDeps {
  links: LinkStore
  quota: MemberQuota
  readDays: ReadDays
  checkLink: LinkChecker
  blocklist: BlocklistStore
  blockedCodes: BlockedList
  settings: RuntimeSettings
  domain: string
  maxRedirectHops: number
  timeZone: string
  now: () => number
}

export interface LinkActions {
  present(link: LinkView): LinkView
  listOwn(
    actor: LinkActor,
    query: Record<string, string | undefined>,
    options?: { limit?: number; withCounts?: boolean },
  ): Promise<ActionResult>
  create(actor: LinkActor, body: unknown): Promise<ActionResult>
  visibleLink(code: string, actor: LinkActor): Promise<LinkView | undefined>
  show(link: LinkView): ActionResult
  patch(code: string, link: LinkView, actor: LinkActor, body: unknown): Promise<ActionResult>
  softDelete(code: string, link: LinkView, actor: LinkActor): Promise<ActionResult>
  restore(code: string, link: LinkView, actor: LinkActor): Promise<ActionResult>
  stats(code: string, query: { from?: string; to?: string }): Promise<ActionResult>
}

const json = (status: number, body: Record<string, unknown>): ActionResult => ({ status, body })

const errorResult = (status: number, error: string, message?: string): ActionResult =>
  json(status, message === undefined ? { error } : { error, message })

const BLOCKLIST_MATCH_MESSAGE =
  'This link matches a blocklist entry. Remove or re-enable it from the blocklist entry.'

const CODE_MESSAGE = 'Use 3-50 lowercase letters or digits, single - or _ between them.'

const RAW_CODE = /^[A-Za-z0-9_-]+$/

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

const ownListQuery = z.object({
  status: z.enum(LINK_FILTERS).optional(),
  q: qParam.optional(),
  deleted: z.literal('1').optional(),
  cursor: z.string().optional(),
})

const notFound = (): ActionResult => errorResult(404, 'not_found')
const invalidRequest = (): ActionResult => errorResult(400, 'invalid_request')

function checkDestination(value: string, domain: string): ActionResult | string {
  try {
    return parseDestination(value, domain)
  } catch (error) {
    if (error instanceof DestinationError) {
      return errorResult(400, 'invalid_destination', error.message)
    }
    throw error
  }
}

function refused(result: Exclude<CheckResult, { ok: true }>, deps: LinkActionDeps): ActionResult {
  const e = checkError(result, deps.domain, deps.maxRedirectHops)
  return errorResult(e.status, e.error, e.message)
}

// Lowercasing is the only change ever made to a requested code.
function checkCode(raw: string, actor: LinkActor, blocked: BlockedList): ActionResult | string {
  const invalid = errorResult(400, 'invalid_code', CODE_MESSAGE)
  if (raw.length > MAX_CODE_LENGTH || !RAW_CODE.test(raw)) return invalid
  const code = normalizeCode(raw)
  if (!isValidCode(code)) return invalid
  const unavailable = errorResult(400, 'code_unavailable', "This code isn't available.")
  if (RESERVED_CODES.has(code)) return unavailable
  if (!actor.isAdmin && isBlockedCode(blocked, code)) return unavailable
  return code
}

const isLocked = (link: LinkView): boolean =>
  link.safetyDisabled !== undefined || link.adminDisabled !== undefined

export function createLinkActions(deps: LinkActionDeps): LinkActions {
  const { links, settings } = deps
  const { limits } = settings
  const nowIso = (): string => new Date(deps.now()).toISOString()
  const linkDeleted = (): ActionResult =>
    errorResult(409, 'link_deleted', 'Restore this link first.')
  const linkLocked = (): ActionResult =>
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
  ): ActionResult {
    return json(200, {
      items: result.links.map(present),
      nextCursor: result.nextKey ? encode(result.nextKey) : null,
      ...(counts ? { counts } : {}),
    })
  }

  async function listOwn(
    actor: LinkActor,
    query: Record<string, string | undefined>,
    { limit, withCounts = true }: { limit?: number; withCounts?: boolean } = {},
  ): Promise<ActionResult> {
    const parsed = ownListQuery.safeParse(query)
    if (!parsed.success) return errorResult(400, 'invalid_request')
    const { cursor, status, q, deleted } = parsed.data
    const sub = actor.googleSub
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
          ...(limit === undefined ? {} : { limit }),
        },
        startKey,
      ),
      !withCounts || startKey || q || status ? undefined : links.ownerCounts(sub),
    ])
    return page(result, encodeIndexCursor, counts)
  }

  // A link the actor may see: missing, another member's, or a tombstone answer undefined.
  async function visibleLink(code: string, actor: LinkActor): Promise<LinkView | undefined> {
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

  const cooldown = (until: number): ActionResult =>
    errorResult(
      429,
      'edit_cooldown',
      `You can change this destination again after ${new Date(until).toISOString()}.`,
    )

  // Answers a refused write after re-reading the link.
  async function refusedWrite(
    code: string,
    actor: LinkActor,
    result: Exclude<UpdateResult, { ok: true }>,
    destinationChanged = false,
  ): Promise<ActionResult> {
    if (result.reason === 'link_removed') {
      return actor.isAdmin ? errorResult(409, 'link_removed') : notFound()
    }
    const link = result.reason === 'conflict' ? await visibleLink(code, actor) : undefined
    if (!link) return notFound()
    if (link.deletedAt !== undefined) return linkDeleted()
    if (!actor.isAdmin && isLocked(link)) return linkLocked()
    const until = cooldownUntil(link)
    if (!actor.isAdmin && destinationChanged && until !== undefined) return cooldown(until)
    return errorResult(409, 'conflict')
  }

  async function create(actor: LinkActor, body: unknown): Promise<ActionResult> {
    const parsed = createBody.safeParse(body)
    if (!parsed.success) return invalidRequest()
    const destination = checkDestination(parsed.data.destination, deps.domain)
    if (typeof destination !== 'string') return destination
    let code: string | undefined
    if (parsed.data.code !== undefined) {
      const checked = checkCode(parsed.data.code, actor, deps.blockedCodes)
      if (typeof checked !== 'string') return checked
      if (await links.get(checked)) return errorResult(409, 'code_taken')
      code = checked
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

  async function clearSafety(
    code: string,
    link: LinkView,
    actor: LinkActor,
  ): Promise<ActionResult> {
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
    if (result.reason !== 'conflict') return refusedWrite(code, actor, result)
    const current = await links.get(code)
    if (current?.safetyDisabled === undefined) return errorResult(409, 'no_safety_hold')
    return current.safetyDisabled.source === 'blocklist'
      ? errorResult(409, 'blocklist_hold', 'Remove or re-enable it from the blocklist entry.')
      : errorResult(409, 'conflict')
  }

  async function patch(
    code: string,
    link: LinkView,
    actor: LinkActor,
    body: unknown,
  ): Promise<ActionResult> {
    const parsed = patchBody.safeParse(body)
    if (!parsed.success) return invalidRequest()
    if (parsed.data.clearSafety !== undefined) {
      return actor.isAdmin ? clearSafety(code, link, actor) : invalidRequest()
    }
    if (link.deletedAt !== undefined) return linkDeleted()
    if (!actor.isAdmin && isLocked(link)) return linkLocked()
    const owners = [actor.googleSub]
    const ownerOnly = link.ownerDisabled !== undefined && link.adminDisabled === undefined
    if (parsed.data.disabled === false && ownerOnly && link.ownerId !== actor.googleSub) {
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
    return refusedWrite(code, actor, result, change.destination !== undefined)
  }

  async function softDelete(code: string, link: LinkView, actor: LinkActor): Promise<ActionResult> {
    const removesOthers = actor.isAdmin && link.ownerId !== actor.googleSub
    if (link.deletedAt !== undefined) {
      // The owner deleted it first: the admin's delete still has to stop the owner restoring it.
      if (!removesOthers || link.deletedBy === 'admin') return linkDeleted()
      const marked = await links.markRemovedByAdmin(code, link.deletedAt)
      if (marked.ok) return json(200, { link: present(marked.link) })
      return refusedWrite(code, actor, marked)
    }
    if (!actor.isAdmin && isLocked(link)) return linkLocked()
    const result = actor.isAdmin
      ? await links.softDelete(code, nowIso(), undefined, removesOthers)
      : await links.softDelete(code, nowIso(), actor.googleSub)
    if (result.ok) return json(200, { link: present(result.link) })
    return refusedWrite(code, actor, result)
  }

  async function restore(code: string, link: LinkView, actor: LinkActor): Promise<ActionResult> {
    if (link.deletedAt === undefined) return errorResult(409, 'link_not_deleted')
    if (!actor.isAdmin && link.deletedBy === 'admin') {
      return errorResult(
        409,
        'removed_by_admin',
        'An admin removed this link, so it cannot be restored.',
      )
    }
    const result = actor.isAdmin
      ? await links.restore(code, link, deps.now())
      : await links.restore(code, link, deps.now(), actor.googleSub)
    if (result.ok) return json(200, { link: present(result.link) })
    return errorResult(409, 'restore_expired', 'This link can no longer be restored.')
  }

  async function stats(code: string, query: { from?: string; to?: string }): Promise<ActionResult> {
    const range = parseRange(query, deps.now(), deps.timeZone)
    if (!range.ok) return errorResult(400, 'invalid_range', range.message)
    const items = await deps.readDays(code, range.from, range.to)
    return json(200, { ...summarize(code, range.from, range.to, items) })
  }

  const show = (link: LinkView): ActionResult => json(200, { link: present(link) })

  return { present, listOwn, create, visibleLink, show, patch, softDelete, restore, stats }
}
