import { z } from 'zod'
import type { BlocklistEntry } from '../../src/check/blocklist.js'
import { ENTRY_KINDS, ENTRY_TYPES, parseEntry } from '../../src/check/blocklist-entry.js'
import { MAX_DESTINATION_LENGTH } from '../../src/shared/destination.js'
import type { ApiDeps, ApiRequest } from './api.js'
import { errorResult, json, type Result } from './http.js'

type Deps = Pick<ApiDeps, 'blocklist' | 'startJob' | 'now' | 'domain'>

const ITEM = /^\/api\/admin\/blocklist\/([A-Za-z0-9_-]{12})(\/confirm|\/reenable)?$/

const entryBody = z.strictObject({
  kind: z.enum(ENTRY_KINDS),
  value: z.string().min(1).max(MAX_DESTINATION_LENGTH),
  type: z.enum(ENTRY_TYPES),
  reason: z.string().trim().min(1).max(500),
  confirmPrivateSuffix: z.boolean().optional(),
})

const notFound = (): Result => errorResult(404, 'not_found')
const methodNotAllowed = (): Result => errorResult(405, 'method_not_allowed')

async function add(deps: Deps, req: ApiRequest): Promise<Result> {
  const parsed = entryBody.safeParse(req.body)
  if (!parsed.success) return errorResult(400, 'invalid_request')
  const { kind, value, type, reason, confirmPrivateSuffix } = parsed.data
  const rule = parseEntry(
    confirmPrivateSuffix === undefined ? { kind, value } : { kind, value, confirmPrivateSuffix },
    deps.domain,
  )
  if (!rule.ok) {
    return errorResult(
      rule.error === 'confirm_private_suffix' ? 409 : 400,
      rule.error,
      rule.message,
    )
  }
  const listed = await deps.blocklist.list()
  const existing = listed.find(
    (e) => e.kind === rule.kind && e.value === rule.value && e.state !== 'removed',
  )
  if (existing?.state === 'active') {
    return errorResult(409, 'entry_exists', 'This entry is already on the blocklist.')
  }
  if (existing) {
    await deps.startJob({ mode: 'preview', entryId: existing.entryId })
    return json(200, { entry: existing })
  }
  const entry = await deps.blocklist.draft({
    kind,
    value: rule.value,
    type,
    reason,
    addedBy: req.claims.email,
    privateSuffix: rule.privateSuffix,
    now: new Date(deps.now()).toISOString(),
  })
  await deps.startJob({ mode: 'preview', entryId: entry.entryId })
  return json(201, { entry })
}

async function confirm(deps: Deps, id: string): Promise<Result> {
  const entry: BlocklistEntry | undefined = await deps.blocklist.get(id)
  if (!entry || entry.state === 'removed') return notFound()
  if (entry.state === 'preview' && entry.previewCount === undefined) {
    return errorResult(409, 'preview_pending', 'Wait for the preview count first.')
  }
  const result = await deps.blocklist.activate(id, new Date(deps.now()).toISOString())
  if (result === 'not_found') return notFound()
  if (result === 'not_preview') {
    return errorResult(409, 'entry_not_draft', 'This entry is already active.')
  }
  await deps.startJob({ mode: 'sweep', entryId: id })
  return json(200, { entry: await deps.blocklist.get(id) })
}

async function reenable(deps: Deps, id: string): Promise<Result> {
  if ((await deps.blocklist.get(id))?.state === 'active') {
    return errorResult(409, 'entry_active', 'Remove the entry first, then re-enable its links.')
  }
  await deps.startJob({ mode: 'reenable', entryId: id })
  return json(202, { started: true })
}

export async function blocklistRoutes(deps: Deps, req: ApiRequest): Promise<Result> {
  if (req.path === '/api/admin/blocklist') {
    if (req.method === 'GET') return json(200, { items: await deps.blocklist.list() })
    return req.method === 'POST' ? add(deps, req) : methodNotAllowed()
  }
  const match = ITEM.exec(req.path)
  if (!match) return notFound()
  const id = match[1]!
  const action = match[2]
  if (action === '/confirm') return req.method === 'POST' ? confirm(deps, id) : methodNotAllowed()
  if (action === '/reenable') return req.method === 'POST' ? reenable(deps, id) : methodNotAllowed()
  if (req.method !== 'DELETE') return methodNotAllowed()
  const removed = await deps.blocklist.remove(id, new Date(deps.now()).toISOString())
  return removed ? json(200, { removed: id }) : notFound()
}
