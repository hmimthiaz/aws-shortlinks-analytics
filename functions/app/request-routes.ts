import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { z } from 'zod'
import { addressDigest, type LoadAddressKey } from '../../src/shared/address-key.js'
import { welcomeMessage } from '../../src/mail/templates.js'
import { errorName } from '../../src/shared/error-name.js'
import { MailDisabledError, type Mailer } from '../../src/shared/mailer.js'
import { DAY_MS } from '../../src/shared/time.js'
import type { ApiDeps, ApiRequest, Routes } from './api.js'
import { errorResult, json, type Result } from './http.js'
import { decodeIndexCursor, encodeIndexCursor } from './index-cursor.js'
import { qParam } from './list-query.js'
import { claimProfile } from './profile-refresh.js'
import type { RequestItem, RequestStore } from './request-store.js'

export type RequestDeps = Pick<ApiDeps, 'settings' | 'now'> & {
  requests: RequestStore
  mailer: Mailer
  loadAddressKey: LoadAddressKey
}

const ADMIN_PATH = /^\/api\/admin\/requests\/([^/]+)\/(approve|reject)$/
const SUB = /^\d{1,255}$/

const notFound = (): Result => errorResult(404, 'not_found')
const methodNotAllowed = (): Result => errorResult(405, 'method_not_allowed')
const invalidRequest = (): Result => errorResult(400, 'invalid_request')
const cannotRequest = (): Result =>
  errorResult(409, 'cannot_request', "You can't send a request now.")
const requestChanged = (): Result =>
  errorResult(409, 'request_changed', 'This request changed. Reload and try again.')
// The admin decides on the request as shown, identified by its createdAt.
const decision = z.strictObject({ createdAt: z.iso.datetime() })

function view(request: RequestItem) {
  return {
    googleSub: request.googleSub,
    email: request.email,
    ...(request.name === undefined ? {} : { name: request.name }),
    ...(request.picture === undefined ? {} : { picture: request.picture }),
    reason: request.reason,
    state: request.state,
    createdAt: request.createdAt,
    ...(request.decidedAt === undefined ? {} : { decidedAt: request.decidedAt }),
    expiresAt: new Date(request.expiresAt).toISOString(),
  }
}

function cancelledAt(error: unknown, index: number): boolean | undefined {
  if (!(error instanceof TransactionCanceledException)) return undefined
  return error.CancellationReasons?.[index]?.Code === 'ConditionalCheckFailed'
}

export function createRequestRoutes(deps: RequestDeps): Routes {
  const { requests, settings } = deps
  const { limits } = settings
  const body = z.strictObject({
    reason: z.string().trim().min(1).max(limits.requestReasonMaxChars),
  })

  async function create(req: ApiRequest): Promise<Result> {
    if (!settings.invitesEnabled) {
      return errorResult(403, 'requests_closed', 'Requests are not open yet.')
    }
    const parsed = body.safeParse(req.body)
    if (!parsed.success) return invalidRequest()
    const { actor, claims } = req
    if (actor.state !== 'stranger') return cannotRequest()
    if (!claims.emailVerified) return errorResult(403, 'email_unverified')
    const now = deps.now()
    const digest = addressDigest(await deps.loadAddressKey(), actor.emailNorm)
    const addr = await requests.getAddr(digest)
    if (addr?.rejectedUntil !== undefined && addr.rejectedUntil > now) return cannotRequest()
    const expiresAt = now + limits.pendingRequestDays * DAY_MS
    const stored = await requests.put(
      {
        googleSub: actor.googleSub,
        email: claims.email,
        emailNorm: actor.emailNorm,
        reason: parsed.data.reason,
        state: 'pending',
        createdAt: new Date(now).toISOString(),
        expiresAt,
        ttl: Math.ceil(expiresAt / 1000),
        ...claimProfile(claims),
      },
      now,
    )
    return stored ? json(201, { state: 'pending' }) : cannotRequest()
  }

  async function list(query: ApiRequest['query']): Promise<Result> {
    const state = query.state ?? 'pending'
    if (state !== 'pending' && state !== 'rejected') return invalidRequest()
    let startKey
    if (query.cursor) {
      startKey = decodeIndexCursor(query.cursor)
      if (!startKey || startKey.gsi1pk !== `REQUESTS#${state}`) return invalidRequest()
    }
    const now = deps.now()
    const options: { q?: string; now: number } = { now }
    if (query.q !== undefined) {
      const q = qParam.safeParse(query.q)
      if (!q.success) return invalidRequest()
      options.q = q.data
    }
    const [page, counts] = await Promise.all([
      requests.listByState(state, startKey, options),
      startKey
        ? undefined
        : Promise.all([
            requests.countByState('pending', now),
            requests.countByState('rejected', now),
          ]),
    ])
    return json(200, {
      items: page.requests.map(view),
      nextCursor: page.nextKey ? encodeIndexCursor(page.nextKey) : null,
      ...(counts ? { counts: { pending: counts[0], rejected: counts[1] } } : {}),
    })
  }

  async function notPending(sub: string, createdAt: string): Promise<Result> {
    const current = await requests.get(sub)
    return current && current.createdAt !== createdAt
      ? requestChanged()
      : errorResult(409, 'request_not_pending')
  }

  async function approve(sub: string, raw: unknown): Promise<Result> {
    const parsed = decision.safeParse(raw)
    if (!parsed.success) return invalidRequest()
    const { createdAt } = parsed.data
    const request = await requests.get(sub)
    if (!request) return notFound()
    if (request.createdAt !== createdAt) return requestChanged()
    const now = deps.now()
    const digest = addressDigest(await deps.loadAddressKey(), request.emailNorm)
    try {
      await requests.transact(requests.approveItems(request, createdAt, digest, now))
    } catch (error) {
      if (cancelledAt(error, 0)) return notPending(sub, createdAt)
      if (cancelledAt(error, 1) || cancelledAt(error, 4)) return errorResult(409, 'already_member')
      if (cancelledAt(error, 2) || cancelledAt(error, 3)) return errorResult(409, 'blocked')
      throw error
    }
    try {
      await deps.mailer.send(welcomeMessage({ to: request.email }, settings, now))
    } catch (error) {
      if (!(error instanceof MailDisabledError)) {
        console.error('Approval mail failed', { error: errorName(error) })
      }
    }
    return json(200, {
      member: {
        googleSub: request.googleSub,
        email: request.email,
        emailNorm: request.emailNorm,
        status: 'active',
        joinedAt: new Date(now).toISOString(),
        via: 'request',
      },
    })
  }

  // A changed address (index 1) is re-read and the reject retried once.
  async function reject(sub: string, raw: unknown): Promise<Result> {
    const parsed = decision.safeParse(raw)
    if (!parsed.success) return invalidRequest()
    const { createdAt } = parsed.data
    const request = await requests.get(sub)
    if (!request) return notFound()
    if (request.createdAt !== createdAt) return requestChanged()
    const now = deps.now()
    const until = now + limits.rejectionCooldownDays * DAY_MS
    const digest = addressDigest(await deps.loadAddressKey(), request.emailNorm)
    for (let attempt = 0; attempt < 2; attempt++) {
      const addr = await requests.getAddr(digest)
      try {
        await requests.transact(requests.rejectItems(request, createdAt, digest, addr, until, now))
        return json(200, {
          request: view({
            ...request,
            state: 'rejected',
            decidedAt: new Date(now).toISOString(),
            expiresAt: until,
          }),
        })
      } catch (error) {
        if (cancelledAt(error, 0)) return notPending(sub, createdAt)
        if (!cancelledAt(error, 1)) throw error
      }
    }
    return errorResult(409, 'conflict')
  }

  return async (req) => {
    if (req.path === '/api/requests') {
      return req.method === 'POST' ? create(req) : methodNotAllowed()
    }
    if (req.path === '/api/admin/requests') {
      return req.method === 'GET' ? list(req.query) : methodNotAllowed()
    }
    if (!req.path.startsWith('/api/admin/requests/')) return undefined
    const match = ADMIN_PATH.exec(req.path)
    const sub = match?.[1]
    if (!match || sub === undefined || !SUB.test(sub)) return notFound()
    if (req.method !== 'POST') return methodNotAllowed()
    return match[2] === 'approve' ? approve(sub, req.body) : reject(sub, req.body)
  }
}
