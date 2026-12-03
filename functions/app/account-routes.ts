import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import { z } from 'zod'
import { normaliseEmail } from '../../src/shared/email.js'
import { DAY_MS } from '../../src/shared/time.js'
import { inviteIndexKey, memberIndexKey, memberKey } from '../../src/shared/table-keys.js'
import type { ApiDeps, ApiRequest, Routes } from './api.js'
import type { DocSend } from './dynamo.js'
import { errorResult, json, type Result } from './http.js'
import { decodeIndexCursor, encodeIndexCursor, type IndexPageKey } from './index-cursor.js'
import { inviteView } from './invite-routes.js'
import type { InviteStore } from './invite-store.js'
import { decodeCursor, encodeCursor, type TableKey } from './link-store.js'
import {
  blockDelete,
  blockPut,
  statusUpdate,
  type BlockItem,
  type BlockKind,
  type MemberItem,
  type MemberStore,
  type TransactItem,
} from './member-store.js'

export type AccountDeps = Pick<ApiDeps, 'settings' | 'admin' | 'now'> & {
  members: MemberStore
  invites: InviteStore
  tableName: string
  send: DocSend
}

const SUB = /^\d{1,255}$/
const MEMBER_PATH = /^\/api\/admin\/members\/([^/]+)(?:\/(block|unblock))?$/
const BLOCK_PATH = /^\/api\/admin\/blocks\/([^/]+)\/([^/]+)$/
// Invite slot keys have two digits.
const MAX_SLOTS = 99
const STATUSES = ['active', 'blocked', 'deleted'] as const

const blockBody = z
  .strictObject({
    email: z.email().max(254).optional(),
    googleSub: z.string().regex(SUB).optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .refine((value) => (value.email === undefined) !== (value.googleSub === undefined))
const memberBlockBody = z.strictObject({ reason: z.string().trim().max(500).optional() })

const notFound = (): Result => errorResult(404, 'not_found')
const invalidRequest = (): Result => errorResult(400, 'invalid_request')
const methodNotAllowed = (): Result => errorResult(405, 'method_not_allowed')
const cannotTargetSelf = (): Result =>
  errorResult(409, 'cannot_target_self', "You can't do that to your own account.")
const cannotRestore = (): Result => errorResult(409, 'cannot_restore')

function cancelledAtFirst(error: unknown): boolean {
  if (!(error instanceof TransactionCanceledException)) return false
  return error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed'
}

function normalised(email: string): string | undefined {
  try {
    return normaliseEmail(email)
  } catch {
    return undefined
  }
}

export interface MemberBlocker {
  // Undefined when the member's status moved first.
  block: (member: MemberItem, reason: string | undefined) => Promise<MemberItem | undefined>
  closeOpenInvites: (googleSub: string) => Promise<void>
}

export function memberBlocker(
  deps: Pick<AccountDeps, 'invites' | 'tableName' | 'send' | 'now'>,
): MemberBlocker {
  const { invites, tableName } = deps

  // System action: members cannot cancel invites, so blocking or deleting closes them.
  async function closeOpenInvites(sub: string): Promise<void> {
    const now = deps.now()
    let startKey: IndexPageKey | undefined
    do {
      const page = await invites.listByInviter(sub, startKey)
      for (const invite of page.invites) {
        if (invite.state === 'open') await invites.close(invite.inviteId, now)
      }
      startKey = page.nextKey
    } while (startKey)
  }

  // A deleted account keeps its status so the purge still runs; the block records refuse it.
  function stillDeleted(googleSub: string): TransactItem {
    return {
      ConditionCheck: {
        TableName: tableName,
        Key: memberKey(googleSub),
        ConditionExpression: '#s = :deleted',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':deleted': 'deleted' },
      },
    }
  }

  async function block(
    member: MemberItem,
    reason: string | undefined,
  ): Promise<MemberItem | undefined> {
    const now = new Date(deps.now()).toISOString()
    const { googleSub, emailNorm } = member
    const deleted = member.status === 'deleted'
    const fields = { googleSub, emailNorm, createdAt: now, ...(reason ? { reason } : {}) }
    try {
      await deps.send(
        new TransactWriteCommand({
          TransactItems: [
            deleted
              ? stillDeleted(googleSub)
              : statusUpdate(tableName, googleSub, ['active'], 'blocked', now),
            blockPut(tableName, { kind: 'sub', ...fields }),
            blockPut(tableName, { kind: 'email', ...fields }),
          ],
        }),
      )
    } catch (error) {
      if (cancelledAtFirst(error)) return undefined
      throw error
    }
    await closeOpenInvites(googleSub)
    return deleted ? member : { ...member, status: 'blocked', blockedAt: now }
  }

  return { block, closeOpenInvites }
}

export function createAccountRoutes(deps: AccountDeps): Routes {
  const { members, invites, settings, tableName } = deps
  const nowIso = (): string => new Date(deps.now()).toISOString()
  const adminEmailNorm = normaliseEmail(deps.admin.email)

  const patchBody = z
    .strictObject({
      invitesOff: z.boolean().optional(),
      extraInvites: z
        .number()
        .int()
        .min(0)
        .max(MAX_SLOTS - settings.limits.openInvitesPerMember)
        .optional(),
    })
    .refine((value) => Object.keys(value).length > 0)

  const isSelf = (sub: string): boolean => sub === deps.admin.googleSub

  async function transact(items: TransactItem[]): Promise<void> {
    await deps.send(new TransactWriteCommand({ TransactItems: items }))
  }

  const { block, closeOpenInvites } = memberBlocker(deps)

  async function blockMember(member: MemberItem, reason: string | undefined): Promise<Result> {
    const blocked = await block(member, reason)
    if (blocked) return json(200, { member: blocked })
    return member.status === 'deleted'
      ? errorResult(409, 'conflict')
      : errorResult(409, 'already_blocked')
  }

  async function unblockMember(member: MemberItem): Promise<MemberItem | undefined> {
    if (member.status === 'deleted') {
      const sub = await members.deleteBlock('sub', member.googleSub)
      const email = await members.deleteBlock('email', member.emailNorm)
      return sub || email ? member : undefined
    }
    try {
      await transact([
        statusUpdate(tableName, member.googleSub, ['blocked'], 'active', nowIso()),
        blockDelete(tableName, 'sub', member.googleSub),
        blockDelete(tableName, 'email', member.emailNorm),
      ])
    } catch (error) {
      if (cancelledAtFirst(error)) return undefined
      throw error
    }
    const active: MemberItem = { ...member, status: 'active' }
    delete active.blockedAt
    delete active.deletedAt
    return active
  }

  async function deleteOwn(req: ApiRequest): Promise<Result> {
    const { actor } = req
    if (actor.isAdmin) return cannotTargetSelf()
    const now = deps.now()
    const member = await members.setStatus(
      actor.googleSub,
      ['active'],
      'deleted',
      new Date(now).toISOString(),
      'self',
    )
    if (!member) return errorResult(409, 'conflict')
    await closeOpenInvites(actor.googleSub)
    const restoreUntil = now + settings.limits.deletedAccountRecoveryDays * DAY_MS
    return json(200, { state: 'deleted', restoreUntil: new Date(restoreUntil).toISOString() })
  }

  async function restoreOwn(req: ApiRequest): Promise<Result> {
    const { actor } = req
    if (actor.state !== 'deleted' || actor.member?.deletedBy === 'admin') return cannotRestore()
    if (actor.restoreUntil !== undefined && actor.restoreUntil <= deps.now()) {
      return errorResult(409, 'restore_expired', 'This account can no longer be restored.')
    }
    const member = await members.setStatus(actor.googleSub, ['deleted'], 'active', nowIso())
    return member ? json(200, { state: 'member' }) : cannotRestore()
  }

  async function listMembers(query: ApiRequest['query']): Promise<Result> {
    const status = query.status ?? 'active'
    if (!(STATUSES as readonly string[]).includes(status)) return invalidRequest()
    const typed = status as (typeof STATUSES)[number]
    let startKey: IndexPageKey | undefined
    if (query.cursor) {
      startKey = decodeIndexCursor(query.cursor)
      if (!startKey || startKey.gsi1pk !== memberIndexKey(typed, '', '').gsi1pk) {
        return invalidRequest()
      }
    }
    const page = await members.listByStatus(typed, startKey)
    return json(200, {
      items: page.members,
      nextCursor: page.nextKey ? encodeIndexCursor(page.nextKey) : null,
    })
  }

  async function showMember(sub: string, query: ApiRequest['query']): Promise<Result> {
    let startKey: IndexPageKey | undefined
    if (query.cursor) {
      startKey = decodeIndexCursor(query.cursor)
      if (!startKey || startKey.gsi1pk !== inviteIndexKey(sub, '', '').gsi1pk) {
        return invalidRequest()
      }
    }
    const member = await members.get(sub)
    if (!member) return notFound()
    const page = await invites.listByInviter(sub, startKey)
    const now = deps.now()
    return json(200, {
      member,
      invites: page.invites.map((invite) => inviteView(invite, now)),
      nextCursor: page.nextKey ? encodeIndexCursor(page.nextKey) : null,
    })
  }

  async function patchMember(sub: string, body: unknown): Promise<Result> {
    const parsed = patchBody.safeParse(body)
    if (!parsed.success) return invalidRequest()
    const member = await members.setAdminFields(sub, parsed.data)
    return member ? json(200, { member }) : notFound()
  }

  async function blockById(sub: string, body: unknown): Promise<Result> {
    const parsed = memberBlockBody.safeParse(body ?? {})
    if (!parsed.success) return invalidRequest()
    const member = await members.get(sub)
    if (!member) return notFound()
    return blockMember(member, parsed.data.reason)
  }

  async function unblockById(sub: string): Promise<Result> {
    const member = await members.get(sub)
    if (!member) return notFound()
    const unblocked = await unblockMember(member)
    return unblocked ? json(200, { member: unblocked }) : errorResult(409, 'not_blocked')
  }

  async function deleteMember(sub: string): Promise<Result> {
    const member = await members.setStatus(sub, ['active', 'blocked'], 'deleted', nowIso(), 'admin')
    if (!member) return errorResult(409, 'already_deleted')
    await closeOpenInvites(sub)
    return json(200, { member })
  }

  async function memberRoute(req: ApiRequest, sub: string, action?: string): Promise<Result> {
    if (!SUB.test(sub)) return notFound()
    if (isSelf(sub)) return cannotTargetSelf()
    if (action === 'block')
      return req.method === 'POST' ? blockById(sub, req.body) : methodNotAllowed()
    if (action === 'unblock') return req.method === 'POST' ? unblockById(sub) : methodNotAllowed()
    switch (req.method) {
      case 'GET':
        return showMember(sub, req.query)
      case 'PATCH':
        return patchMember(sub, req.body)
      case 'DELETE':
        return deleteMember(sub)
      default:
        return methodNotAllowed()
    }
  }

  async function listBlocks(query: ApiRequest['query']): Promise<Result> {
    let startKey: TableKey | undefined
    if (query.cursor) {
      startKey = decodeCursor(query.cursor)
      if (!startKey) return invalidRequest()
    }
    const page = await members.listBlocks(startKey)
    return json(200, {
      items: page.blocks,
      nextCursor: page.nextKey ? encodeCursor(page.nextKey) : null,
    })
  }

  // Friends-only scale: every page of active then deleted members is read.
  async function memberByEmail(emailNorm: string): Promise<MemberItem | undefined> {
    for (const status of ['active', 'deleted'] as const) {
      let startKey: IndexPageKey | undefined
      do {
        const page = await members.listByStatus(status, startKey)
        const found = page.members.find((member) => member.emailNorm === emailNorm)
        if (found) return found
        startKey = page.nextKey
      } while (startKey)
    }
    return undefined
  }

  async function addBlock(body: unknown): Promise<Result> {
    const parsed = blockBody.safeParse(body)
    if (!parsed.success) return invalidRequest()
    const { email, googleSub, reason } = parsed.data
    let block: BlockItem
    if (googleSub !== undefined) {
      if (isSelf(googleSub)) return cannotTargetSelf()
      const member = await members.get(googleSub)
      if (member) return blockMember(member, reason)
      block = { kind: 'sub', googleSub, createdAt: nowIso() }
    } else {
      const emailNorm = normalised(email ?? '')
      if (emailNorm === undefined) return invalidRequest()
      if (emailNorm === adminEmailNorm) return cannotTargetSelf()
      const member = await memberByEmail(emailNorm)
      if (member) return blockMember(member, reason)
      block = { kind: 'email', emailNorm, createdAt: nowIso() }
    }
    if (reason) block.reason = reason
    const stored = await members.putBlock(block)
    return stored ? json(201, { block }) : errorResult(409, 'already_blocked')
  }

  async function removeBlock(kindSegment: string, valueSegment: string): Promise<Result> {
    if (kindSegment !== 'sub' && kindSegment !== 'email') return notFound()
    const kind: BlockKind = kindSegment
    let value: string
    try {
      value = decodeURIComponent(valueSegment)
    } catch {
      return notFound()
    }
    if (kind === 'sub' ? !SUB.test(value) : value.length > 254) return notFound()
    if (kind === 'sub' ? isSelf(value) : value === adminEmailNorm) return cannotTargetSelf()
    if (kind === 'sub') {
      const member = await members.get(value)
      if (member?.status === 'blocked' || member?.status === 'deleted') {
        const unblocked = await unblockMember(member)
        return unblocked ? json(200, { ok: true }) : errorResult(409, 'not_blocked')
      }
    }
    return (await members.deleteBlock(kind, value)) ? json(200, { ok: true }) : notFound()
  }

  return async (req) => {
    if (req.path === '/api/account') {
      return req.method === 'DELETE' ? deleteOwn(req) : methodNotAllowed()
    }
    if (req.path === '/api/account/restore') {
      return req.method === 'POST' ? restoreOwn(req) : methodNotAllowed()
    }
    if (req.path === '/api/admin/members') {
      return req.method === 'GET' ? listMembers(req.query) : methodNotAllowed()
    }
    if (req.path === '/api/admin/blocks') {
      if (req.method === 'GET') return listBlocks(req.query)
      return req.method === 'POST' ? addBlock(req.body) : methodNotAllowed()
    }
    if (req.path.startsWith('/api/admin/members/')) {
      const match = MEMBER_PATH.exec(req.path)
      return match ? memberRoute(req, match[1] ?? '', match[2]) : notFound()
    }
    if (req.path.startsWith('/api/admin/blocks/')) {
      const match = BLOCK_PATH.exec(req.path)
      if (!match) return notFound()
      return req.method === 'DELETE'
        ? removeBlock(match[1] ?? '', match[2] ?? '')
        : methodNotAllowed()
    }
    return undefined
  }
}
