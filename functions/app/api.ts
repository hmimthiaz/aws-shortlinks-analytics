import { z } from 'zod'
import type { BlocklistStore } from '../../src/check/blocklist.js'
import { checkError, type CheckResult, type LinkChecker } from '../../src/check/check-link.js'
import { DestinationError, parseDestination } from '../../src/shared/destination.js'
import { isValidCode, isValidCustomCode, normalizeCode } from '../../src/shared/link-code.js'
import { blocklistRoutes } from './blocklist-routes.js'
import { errorResult, json, type Result } from './http.js'
import type { IdClaims } from './id-token.js'
import type { StartJob } from './jobs-client.js'
import {
  decodeCursor,
  encodeCursor,
  type LinkPatch,
  type LinkStore,
  type TableKey,
} from './link-store.js'
import { parseRange, summarize, type ReadDays } from './stats-reader.js'

export interface ApiDeps {
  links: LinkStore
  readDays: ReadDays
  checkLink: LinkChecker
  blocklist: BlocklistStore
  startJob: StartJob
  domain: string
  maxRedirectHops: number
  timeZone: string
  now: () => number
}

export interface ApiRequest {
  method: string
  path: string
  query: Record<string, string | undefined>
  body: unknown
  claims: IdClaims
}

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
  })
  .refine((value) => Object.keys(value).length > 0)

const LINK_PATH = /^\/api\/links\/([^/]+)$/
const STATS_PATH = /^\/api\/links\/([^/]+)\/stats$/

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

export function createApi(deps: ApiDeps): (req: ApiRequest) => Promise<Result> {
  const { links } = deps
  const nowIso = (): string => new Date(deps.now()).toISOString()

  async function list(query: ApiRequest['query']): Promise<Result> {
    let startKey: TableKey | undefined
    if (query.cursor) {
      startKey = decodeCursor(query.cursor)
      if (!startKey) return errorResult(400, 'invalid_cursor')
    }
    const page = startKey ? await links.list(startKey) : await links.list()
    return json(200, {
      items: page.links,
      nextCursor: page.nextKey ? encodeCursor(page.nextKey) : null,
    })
  }

  async function create(req: ApiRequest, ownerId: string): Promise<Result> {
    const parsed = createBody.safeParse(req.body)
    if (!parsed.success) return invalidRequest()
    const destination = checkDestination(parsed.data.destination, deps.domain)
    if (typeof destination !== 'string') return destination
    let code: string | undefined
    if (parsed.data.code !== undefined) {
      code = normalizeCode(parsed.data.code)
      if (!isValidCustomCode(code)) return errorResult(400, 'invalid_code', CODE_MESSAGE)
    }
    const check = await deps.checkLink({ url: destination, pool: 'member', googleSub: ownerId })
    if (!check.ok) return refused(check, deps)
    const now = nowIso()
    const input = { destination, redirectChain: check.chain, lastCheckedAt: now, ownerId, now }
    const result = await links.create(code === undefined ? input : { ...input, code })
    if (result.ok) return json(201, { link: result.link })
    return result.reason === 'code_taken'
      ? errorResult(409, 'code_taken')
      : errorResult(503, 'code_generation_failed')
  }

  async function patch(code: string, req: ApiRequest, ownerId: string): Promise<Result> {
    const parsed = patchBody.safeParse(req.body)
    if (!parsed.success) return invalidRequest()
    const change: LinkPatch = {}
    if (parsed.data.destination !== undefined) {
      const destination = checkDestination(parsed.data.destination, deps.domain)
      if (typeof destination !== 'string') return destination
      const check = await deps.checkLink({ url: destination, pool: 'member', googleSub: ownerId })
      if (!check.ok) return refused(check, deps)
      change.destination = destination
      change.redirectChain = check.chain
      change.lastCheckedAt = nowIso()
    }
    if (parsed.data.disabled !== undefined) change.disabled = parsed.data.disabled
    const owners = [ownerId, req.claims.sub, 'seed-script']
    const result = await links.update(code, change, owners, nowIso())
    if (result.ok) return json(200, { link: result.link })
    return result.reason === 'not_found' ? notFound() : errorResult(409, 'link_removed')
  }

  async function stats(code: string, query: ApiRequest['query']): Promise<Result> {
    const range = parseRange(query, deps.now(), deps.timeZone)
    if (!range.ok) return errorResult(400, 'invalid_range', range.message)
    const items = await deps.readDays(code, range.from, range.to)
    return json(200, summarize(code, range.from, range.to, items))
  }

  return async (req) => {
    if (req.path === '/api/me') {
      return req.method === 'GET' ? json(200, { email: req.claims.email }) : methodNotAllowed()
    }
    if (req.path === '/api/links') {
      if (req.method === 'GET') return list(req.query)
      if (req.method === 'POST') {
        return req.claims.googleSub === null ? notApproved() : create(req, req.claims.googleSub)
      }
      return methodNotAllowed()
    }
    const statsMatch = STATS_PATH.exec(req.path)
    if (statsMatch) {
      const code = pathCode(statsMatch[1] ?? '')
      if (!code) return notFound()
      return req.method === 'GET' ? stats(code, req.query) : methodNotAllowed()
    }
    const linkMatch = LINK_PATH.exec(req.path)
    if (linkMatch) {
      const code = pathCode(linkMatch[1] ?? '')
      if (!code) return notFound()
      if (req.method === 'GET') {
        const link = await links.get(code)
        return link ? json(200, { link }) : notFound()
      }
      if (req.method !== 'PATCH' && req.method !== 'DELETE') return methodNotAllowed()
      const ownerId = req.claims.googleSub
      if (ownerId === null) return notApproved()
      if (req.method === 'PATCH') return patch(code, req, ownerId)
      const result = await links.remove(code, nowIso())
      return result.ok ? json(200, { link: result.link }) : notFound()
    }
    if (req.path === '/api/admin/blocklist' || req.path.startsWith('/api/admin/blocklist/')) {
      return blocklistRoutes(deps, req)
    }
    return notFound()
  }
}
