import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi, type Mock } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { Actor } from '../functions/app/actor.js'
import { memberBlocker } from '../functions/app/account-routes.js'
import { createApi, type ApiRequest } from '../functions/app/api.js'
import type { DocCommand } from '../functions/app/dynamo.js'
import { encodeIndexCursor } from '../functions/app/index-cursor.js'
import type { IdClaims } from '../functions/app/id-token.js'
import type { InviteItem, InviteStore } from '../functions/app/invite-store.js'
import type { MemberItem } from '../functions/app/member-store.js'
import type { RequestStore } from '../functions/app/request-store.js'
import { disabledMailer } from './helpers/mailer.js'
import { memberKey } from '../src/shared/table-keys.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { testBlockedCodes } from './helpers/blocked-codes.js'

const NOW = Date.parse('2026-12-03T10:00:00.000Z')
const NOW_ISO = new Date(NOW).toISOString()
const DAY = 86_400_000
const ADMIN = { email: 'Ops@Example.com', googleSub: '1234567890' }
const config = loadConfig('test/fixtures/deploy.json')
const base = settingsFromConfig(config, { app: `app.${config.domain}` })
const settings = {
  ...base,
  limits: { ...base.limits, openInvitesPerMember: 5, deletedAccountRecoveryDays: 7 },
}

const memberClaims: IdClaims = {
  sub: 'sub-2',
  email: 'Me@x.test',
  emailVerified: true,
  googleSub: '555',
  hd: null,
}
const adminClaims: IdClaims = { ...memberClaims, email: ADMIN.email, googleSub: ADMIN.googleSub }

function memberActor(extra: Partial<Actor> = {}): Actor {
  return {
    claims: memberClaims,
    googleSub: '555',
    emailNorm: 'me@x.test',
    isAdmin: false,
    state: 'member',
    ...extra,
  }
}
const adminActor: Actor = {
  claims: adminClaims,
  googleSub: ADMIN.googleSub,
  emailNorm: 'ops@example.com',
  isAdmin: true,
  state: 'member',
}

function member(over: Partial<MemberItem> = {}): MemberItem {
  return {
    googleSub: '111',
    email: 'A.B@gmail.com',
    emailNorm: 'ab@gmail.com',
    status: 'active',
    joinedAt: '2026-11-01T00:00:00.000Z',
    via: 'invite',
    addr: 'dig',
    ...over,
  }
}

function invite(inviteId: string, state: InviteItem['state']): InviteItem {
  return {
    inviteId,
    inviterSub: '111',
    addr: 'addr',
    sentAt: NOW_ISO,
    expiresAt: NOW + DAY,
    state,
    ttl: 1,
    ...(state === 'accepted' ? { acceptedBy: '222' } : {}),
  }
}

function cancelled(...codes: string[]) {
  return new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  })
}

const INDEX_KEY = (status: string) => ({
  pk: 'MEMBER#x',
  sk: 'MEMBER',
  gsi1pk: `MEMBERS#${status}`,
  gsi1sk: 'x',
})

function setup() {
  const members = {
    get: vi.fn().mockResolvedValue(undefined),
    setStatus: vi.fn(),
    restoreSelfDeleted: vi.fn(),
    setAdminFields: vi.fn(),
    listByStatus: vi.fn().mockResolvedValue({ members: [] }),
    countByStatus: vi.fn().mockResolvedValue(0),
    getBlock: vi.fn(),
    putBlock: vi.fn().mockResolvedValue(true),
    deleteBlock: vi.fn().mockResolvedValue(true),
    listBlocks: vi.fn().mockResolvedValue({ blocks: [] }),
    updateProfile: vi.fn().mockResolvedValue(undefined),
    profiles: vi.fn().mockResolvedValue(new Map()),
  }
  const invites = {
    listByInviter: vi.fn().mockResolvedValue({ invites: [] }),
    close: vi.fn().mockResolvedValue({ ok: true }),
    counts: vi.fn().mockResolvedValue({ pending: 0, available: 5 }),
  }
  const send = vi.fn<(command: DocCommand) => Promise<object>>().mockResolvedValue({})
  const links = {
    create: vi.fn(),
    get: vi.fn(),
    ownerLinks: vi.fn().mockResolvedValue({ links: [] }),
    ownerCounts: vi.fn(),
    allLinks: vi.fn(),
    update: vi.fn(),
    clearSafety: vi.fn(),
    softDelete: vi.fn(),
    restore: vi.fn(),
    markRemovedByAdmin: vi.fn(),
  }
  const api = createApi({
    links,
    quota: { reserveLink: vi.fn(), releaseLink: vi.fn() },
    readDays: vi.fn(),
    checkLink: vi.fn(),
    blocklist: {} as never,
    blockedCodes: testBlockedCodes,
    startJob: vi.fn(),
    requests: { get: vi.fn() } as unknown as RequestStore,
    messages: {} as never,
    invites: invites as unknown as InviteStore,
    members,
    tableName: 'data',
    send,
    mailer: disabledMailer(),
    loadAddressKey: () => Promise.resolve('k'),
    admin: ADMIN,
    settings,
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now: () => NOW,
  })
  const call = (
    method: string,
    path: string,
    extra: Partial<Pick<ApiRequest, 'query' | 'body' | 'actor'>> = {},
  ) => {
    const actor = extra.actor ?? adminActor
    return api({ method, path, query: {}, body: undefined, claims: actor.claims, ...extra, actor })
  }
  const transactItems = (n = 0) =>
    (send.mock.calls.map(([command]) => command).filter(isTransact)[n] as TransactWriteCommand)
      .input.TransactItems ?? []
  return { members, invites, links, send, call, transactItems }
}

type Send = Mock<(command: DocCommand) => Promise<object>>

const isTransact = (command: DocCommand) => command instanceof TransactWriteCommand

// Rejects only the transactions, so the grant cleanup Queries still answer.
function rejectTransactions(send: Send, error: Error) {
  send.mockImplementation((command: DocCommand) =>
    isTransact(command) ? Promise.reject(error) : Promise.resolve({}),
  )
}

const parse = (result: { body?: string }) =>
  JSON.parse(result.body ?? '') as Record<string, unknown>
const outcome = (result: { statusCode?: number; body?: string }) => [
  result.statusCode,
  parse(result).error,
]

describe('member account routes', () => {
  it('deletes the account, closes open invites and reports the restore deadline', async () => {
    const { members, invites, call } = setup()
    members.setStatus.mockResolvedValue(member({ googleSub: '555', status: 'deleted' }))
    invites.listByInviter.mockResolvedValue({
      invites: [invite('i1', 'open'), invite('i2', 'accepted'), invite('i3', 'open')],
    })
    const res = await call('DELETE', '/api/account', { actor: memberActor() })
    expect(res.statusCode).toBe(200)
    expect(members.setStatus).toHaveBeenCalledWith('555', ['active'], 'deleted', NOW_ISO, 'self')
    expect(invites.listByInviter).toHaveBeenCalledWith('555', undefined)
    expect(invites.close.mock.calls).toEqual([
      ['i1', NOW],
      ['i3', NOW],
    ])
    expect(parse(res)).toEqual({
      state: 'deleted',
      restoreUntil: new Date(NOW + 7 * DAY).toISOString(),
    })
  })

  it('restores within the window only, and never a blocked account', async () => {
    const { members, call } = setup()
    members.restoreSelfDeleted.mockResolvedValue(true)
    const deletedAt = new Date(NOW - 3 * DAY).toISOString()
    const recent = memberActor({
      state: 'deleted',
      restoreUntil: NOW - 3 * DAY + 7 * DAY,
      member: member({ googleSub: '555', status: 'deleted', deletedAt, deletedBy: 'self' }),
    })
    const ok = await call('POST', '/api/account/restore', { actor: recent })
    expect([ok.statusCode, parse(ok)]).toEqual([200, { state: 'member' }])
    expect(members.restoreSelfDeleted).toHaveBeenCalledWith(
      '555',
      ['ab@gmail.com', 'me@x.test'],
      deletedAt,
      new Date(NOW - 7 * DAY).toISOString(),
      NOW_ISO,
    )
    expect(members.setStatus).not.toHaveBeenCalled()

    members.restoreSelfDeleted.mockClear()
    const old = memberActor({ state: 'deleted', restoreUntil: NOW - 8 * DAY + 7 * DAY })
    const expired = await call('POST', '/api/account/restore', { actor: old })
    expect(outcome(expired)).toEqual([409, 'restore_expired'])
    expect(members.restoreSelfDeleted).not.toHaveBeenCalled()

    const blocked = await call('POST', '/api/account/restore', {
      actor: memberActor({ state: 'blocked' }),
    })
    expect(outcome(blocked)).toEqual([409, 'cannot_restore'])
    expect(members.restoreSelfDeleted).not.toHaveBeenCalled()
  })

  it('refuses a restore when the stored account no longer matches what was seen', async () => {
    const { members, call } = setup()
    members.restoreSelfDeleted.mockResolvedValue(undefined)
    const deletedAt = new Date(NOW - 3 * DAY).toISOString()
    const actor = memberActor({
      state: 'deleted',
      restoreUntil: NOW + 4 * DAY,
      member: member({ googleSub: '555', status: 'deleted', deletedAt, deletedBy: 'self' }),
    })
    const res = await call('POST', '/api/account/restore', { actor })
    expect(outcome(res)).toEqual([409, 'cannot_restore'])
  })

  it('refuses to restore an account the admin deleted', async () => {
    const { members, call } = setup()
    const byAdmin = memberActor({
      state: 'deleted',
      member: member({ googleSub: '555', status: 'deleted', deletedBy: 'admin' }),
    })
    const res = await call('POST', '/api/account/restore', { actor: byAdmin })
    expect(outcome(res)).toEqual([409, 'cannot_restore'])
    expect(members.restoreSelfDeleted).not.toHaveBeenCalled()
  })
})

describe('admin self-target', () => {
  it('refuses every route aimed at the admin account', async () => {
    const { members, send, call } = setup()
    expect(outcome(await call('DELETE', '/api/account'))).toEqual([409, 'cannot_target_self'])
    const self = `/api/admin/members/${ADMIN.googleSub}`
    expect(outcome(await call('POST', `${self}/block`))).toEqual([409, 'cannot_target_self'])
    expect(outcome(await call('DELETE', self))).toEqual([409, 'cannot_target_self'])
    const bySub = await call('POST', '/api/admin/blocks', { body: { googleSub: ADMIN.googleSub } })
    expect(outcome(bySub)).toEqual([409, 'cannot_target_self'])
    const byEmail = await call('POST', '/api/admin/blocks', { body: { email: 'OPS@EXAMPLE.COM' } })
    expect(outcome(byEmail)).toEqual([409, 'cannot_target_self'])
    expect(members.setStatus).not.toHaveBeenCalled()
    expect(members.putBlock).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })
})

describe('admin block and unblock', () => {
  it('blocks a member in one transaction and closes their open invites', async () => {
    const { members, invites, call, transactItems } = setup()
    members.get.mockResolvedValue(member())
    invites.listByInviter.mockResolvedValue({ invites: [invite('i1', 'open')] })
    const res = await call('POST', '/api/admin/members/111/block', { body: { reason: ' spam ' } })
    expect(res.statusCode).toBe(200)
    expect(parse(res).member).toMatchObject({ googleSub: '111', status: 'blocked' })
    const [status, subBlock, emailBlock] = transactItems()
    expect(status?.Update?.ConditionExpression).toBe('#s IN (:f0)')
    expect(status?.Update?.ExpressionAttributeValues).toMatchObject({
      ':f0': 'active',
      ':to': 'blocked',
    })
    const both = { googleSub: '111', emailNorm: 'ab@gmail.com', reason: 'spam' }
    expect(subBlock?.Put?.Item).toMatchObject({ pk: 'BLOCK#SUB#111', ...both })
    expect(emailBlock?.Put?.Item).toMatchObject({ pk: 'BLOCK#EMAIL#ab@gmail.com', ...both })
    expect(invites.close).toHaveBeenCalledWith('i1', NOW)
  })

  it('answers already_blocked when the status condition fails', async () => {
    const { members, send, invites, call } = setup()
    members.get.mockResolvedValue(member({ status: 'blocked' }))
    send.mockRejectedValue(cancelled('ConditionalCheckFailed', 'None', 'None'))
    const res = await call('POST', '/api/admin/members/111/block')
    expect(outcome(res)).toEqual([409, 'already_blocked'])
    expect(invites.close).not.toHaveBeenCalled()
  })

  it('unblocks a blocked member and refuses one that is not blocked', async () => {
    const { members, send, call, transactItems } = setup()
    members.get.mockResolvedValue(member({ status: 'blocked', blockedAt: NOW_ISO }))
    const res = await call('POST', '/api/admin/members/111/unblock')
    expect(res.statusCode).toBe(200)
    expect(parse(res).member).toMatchObject({ status: 'active' })
    expect(parse(res).member).not.toHaveProperty('blockedAt')
    const [status, subDelete, emailDelete] = transactItems()
    expect(status?.Update?.ExpressionAttributeValues).toMatchObject({
      ':f0': 'blocked',
      ':to': 'active',
    })
    expect(subDelete?.Delete?.Key).toEqual({ pk: 'BLOCK#SUB#111', sk: 'BLOCK' })
    expect(emailDelete?.Delete?.Key).toEqual({ pk: 'BLOCK#EMAIL#ab@gmail.com', sk: 'BLOCK' })

    rejectTransactions(send, cancelled('ConditionalCheckFailed', 'None', 'None'))
    const again = await call('POST', '/api/admin/members/111/unblock')
    expect(outcome(again)).toEqual([409, 'not_blocked'])
  })

  it('blocks a deleted account without changing its status, so the purge still runs', async () => {
    const { members, invites, send, call, transactItems } = setup()
    const deleted = member({ status: 'deleted', deletedAt: NOW_ISO, deletedBy: 'self' })
    members.get.mockResolvedValue(deleted)
    invites.listByInviter.mockResolvedValue({ invites: [invite('i1', 'open')] })
    const res = await call('POST', '/api/admin/members/111/block')
    expect(res.statusCode).toBe(200)
    expect(parse(res).member).toEqual(deleted)
    const [check, subBlock, emailBlock] = transactItems()
    expect(check?.Update).toBeUndefined()
    expect(check?.ConditionCheck).toEqual({
      TableName: 'data',
      Key: memberKey('111'),
      ConditionExpression: '#s = :deleted',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':deleted': 'deleted' },
    })
    expect(subBlock?.Put?.Item).toMatchObject({ pk: 'BLOCK#SUB#111' })
    expect(emailBlock?.Put?.Item).toMatchObject({ pk: 'BLOCK#EMAIL#ab@gmail.com' })
    expect(invites.close).toHaveBeenCalledWith('i1', NOW)

    send.mockRejectedValue(cancelled('ConditionalCheckFailed', 'None', 'None'))
    expect(outcome(await call('POST', '/api/admin/members/111/block'))).toEqual([409, 'conflict'])
  })

  it('unblocks a deleted account by removing the block records only', async () => {
    const { members, send, call } = setup()
    const deleted = member({ status: 'deleted', deletedAt: NOW_ISO, deletedBy: 'self' })
    members.get.mockResolvedValue(deleted)
    const res = await call('POST', '/api/admin/members/111/unblock')
    expect(res.statusCode).toBe(200)
    expect(parse(res).member).toEqual(deleted)
    expect(members.deleteBlock.mock.calls).toEqual([
      ['sub', '111'],
      ['email', 'ab@gmail.com'],
    ])
    expect(send.mock.calls.some(([command]) => isTransact(command))).toBe(false)
    expect(members.setStatus).not.toHaveBeenCalled()

    const bySub = await call('DELETE', '/api/admin/blocks/sub/111')
    expect([bySub.statusCode, parse(bySub)]).toEqual([200, { ok: true }])
    expect(members.deleteBlock).toHaveBeenCalledTimes(4)
    expect(send.mock.calls.some(([command]) => isTransact(command))).toBe(false)

    members.deleteBlock.mockResolvedValue(false)
    const again = await call('POST', '/api/admin/members/111/unblock')
    expect(outcome(again)).toEqual([409, 'not_blocked'])
  })

  it('also lifts the other email block recorded at sign-in', async () => {
    const { members, call, transactItems } = setup()
    members.get.mockResolvedValue(
      member({ status: 'blocked', blockedAt: NOW_ISO, blockedEmailNorm: 'new@x.test' }),
    )
    const res = await call('POST', '/api/admin/members/111/unblock')
    expect(res.statusCode).toBe(200)
    expect(parse(res).member).not.toHaveProperty('blockedEmailNorm')
    const [status, , , otherDelete] = transactItems()
    expect(status?.Update?.UpdateExpression).toContain('blockedEmailNorm')
    expect(otherDelete?.Delete?.Key).toEqual({ pk: 'BLOCK#EMAIL#new@x.test', sk: 'BLOCK' })
  })

  it('deletes a member account and closes their open invites', async () => {
    const { members, invites, call } = setup()
    members.setStatus.mockResolvedValueOnce(member({ status: 'deleted' }))
    invites.listByInviter.mockResolvedValue({ invites: [invite('i1', 'open')] })
    const res = await call('DELETE', '/api/admin/members/111')
    expect(res.statusCode).toBe(200)
    expect(members.setStatus).toHaveBeenCalledWith(
      '111',
      ['active', 'blocked'],
      'deleted',
      NOW_ISO,
      'admin',
    )
    expect(invites.close).toHaveBeenCalledWith('i1', NOW)
    members.setStatus.mockResolvedValueOnce(undefined)
    expect(outcome(await call('DELETE', '/api/admin/members/111'))).toEqual([
      409,
      'already_deleted',
    ])
  })

  it('answers 404 for a malformed sub', async () => {
    const { call } = setup()
    expect((await call('GET', '/api/admin/members/abc')).statusCode).toBe(404)
  })
})

describe('block at sign-in', () => {
  const ACTIVE = member()
  const subFound = { kind: 'sub' as const, value: '111', reason: 'spam' }
  const emailFound = { kind: 'email' as const, value: 'ab@gmail.com' }
  const otherFound = { kind: 'email' as const, value: 'new@x.test', reason: 'spam' }

  function blocker() {
    const send = vi.fn<(command: DocCommand) => Promise<object>>().mockResolvedValue({})
    const members = { get: vi.fn() }
    const invites = {
      listByInviter: vi.fn().mockResolvedValue({ invites: [invite('i1', 'open')] }),
      close: vi.fn().mockResolvedValue({ ok: true }),
    }
    const { blockAtSignIn } = memberBlocker({
      members: members as never,
      invites: invites as unknown as InviteStore,
      tableName: 'data',
      send,
      now: () => NOW,
    })
    const items = () => (send.mock.calls[0]?.[0] as TransactWriteCommand).input.TransactItems ?? []
    return { send, members, invites, blockAtSignIn, items }
  }

  it('checks the triggering block and adds only the missing ones without overwriting', async () => {
    const { blockAtSignIn, items, invites } = blocker()
    expect(await blockAtSignIn(ACTIVE, [subFound])).toBe(true)
    const [status, check, emailPut, extra] = items()
    expect(status?.Update?.ExpressionAttributeValues).toMatchObject({ ':to': 'blocked' })
    expect(status?.Update?.UpdateExpression).not.toContain('blockedEmailNorm')
    expect(check?.ConditionCheck).toEqual({
      TableName: 'data',
      Key: { pk: 'BLOCK#SUB#111', sk: 'BLOCK' },
      ConditionExpression: 'attribute_exists(pk)',
    })
    expect(emailPut?.Put).toMatchObject({
      Item: { pk: 'BLOCK#EMAIL#ab@gmail.com', reason: 'spam', createdAt: NOW_ISO },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    expect(extra).toBeUndefined()
    expect(invites.close).toHaveBeenCalledWith('i1', NOW)
  })

  it('skips a block record that already exists', async () => {
    const { blockAtSignIn, items } = blocker()
    await blockAtSignIn(ACTIVE, [subFound, emailFound])
    expect(items()).toHaveLength(2)
  })

  it('records an email block that differs from the profile email', async () => {
    const { blockAtSignIn, items } = blocker()
    await blockAtSignIn(ACTIVE, [otherFound])
    const [status, check, subPut, emailPut] = items()
    expect(status?.Update?.UpdateExpression).toContain('blockedEmailNorm = :blockedEmail')
    expect(status?.Update?.ExpressionAttributeValues).toMatchObject({
      ':blockedEmail': 'new@x.test',
    })
    expect(check?.ConditionCheck?.Key).toEqual({ pk: 'BLOCK#EMAIL#new@x.test', sk: 'BLOCK' })
    expect(subPut?.Put?.Item).toMatchObject({ pk: 'BLOCK#SUB#111' })
    expect(emailPut?.Put?.Item).toMatchObject({ pk: 'BLOCK#EMAIL#ab@gmail.com' })
  })

  it('answers not blocked when the admin removed the triggering block', async () => {
    const { send, blockAtSignIn, invites } = blocker()
    send.mockRejectedValue(cancelled('None', 'ConditionalCheckFailed', 'None'))
    expect(await blockAtSignIn(ACTIVE, [subFound])).toBe(false)
    expect(invites.close).not.toHaveBeenCalled()
  })

  it('stays blocked when the status moved first', async () => {
    const { send, blockAtSignIn } = blocker()
    send.mockRejectedValue(cancelled('ConditionalCheckFailed', 'None', 'None'))
    expect(await blockAtSignIn(ACTIVE, [subFound])).toBe(true)
  })

  it('re-reads the member after a transaction conflict', async () => {
    const { send, members, blockAtSignIn } = blocker()
    const conflict = cancelled('TransactionConflict', 'None', 'None')
    send.mockRejectedValue(conflict)
    members.get.mockResolvedValueOnce(member({ status: 'blocked' }))
    expect(await blockAtSignIn(ACTIVE, [subFound])).toBe(true)
    members.get.mockResolvedValueOnce(ACTIVE)
    await expect(blockAtSignIn(ACTIVE, [subFound])).rejects.toBe(conflict)
    expect(members.get).toHaveBeenCalledTimes(2)
  })

  it('logs and continues when closing invites fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { invites, blockAtSignIn } = blocker()
    invites.listByInviter.mockRejectedValue(new TypeError('MEMBER#111 failed'))
    expect(await blockAtSignIn(ACTIVE, [subFound])).toBe(true)
    expect(error).toHaveBeenCalledExactlyOnceWith('Closing invites after a block failed', {
      error: 'TypeError',
    })
    error.mockRestore()
  })
})

describe('admin blocks list', () => {
  it('blocks an email with no member after reading every page of both statuses', async () => {
    const { members, send, call } = setup()
    members.listByStatus
      .mockResolvedValueOnce({
        members: [member({ emailNorm: 'o@x.test' })],
        nextKey: INDEX_KEY('active'),
      })
      .mockResolvedValueOnce({ members: [member({ emailNorm: 'p@x.test' })] })
      .mockResolvedValueOnce({ members: [] })
    const res = await call('POST', '/api/admin/blocks', { body: { email: 'X@Example.com' } })
    expect(res.statusCode).toBe(201)
    expect(members.listByStatus.mock.calls).toEqual([
      ['active', undefined],
      ['active', INDEX_KEY('active')],
      ['deleted', undefined],
    ])
    expect(members.putBlock).toHaveBeenCalledWith({
      kind: 'email',
      emailNorm: 'x@example.com',
      createdAt: NOW_ISO,
    })
    expect(send).not.toHaveBeenCalled()
  })

  it('requires exactly one of email and googleSub', async () => {
    const { call } = setup()
    const both = await call('POST', '/api/admin/blocks', {
      body: { email: 'x@example.com', googleSub: '42' },
    })
    expect(outcome(both)).toEqual([400, 'invalid_request'])
    expect(outcome(await call('POST', '/api/admin/blocks', { body: {} }))).toEqual([
      400,
      'invalid_request',
    ])
  })

  it('blocks the member behind an email, including a deleted one', async () => {
    const { members, invites, call, transactItems } = setup()
    const deleted = member({ status: 'deleted' })
    members.listByStatus
      .mockResolvedValueOnce({ members: [] })
      .mockResolvedValueOnce({ members: [deleted] })
    invites.listByInviter.mockResolvedValue({ invites: [invite('i1', 'open')] })
    const res = await call('POST', '/api/admin/blocks', { body: { email: 'A.B@gmail.com' } })
    expect(res.statusCode).toBe(200)
    const items = transactItems()
    expect(items).toHaveLength(3)
    expect(items[0]?.ConditionCheck?.Key).toEqual(memberKey('111'))
    expect(items[1]?.Put?.Item).toMatchObject({ pk: 'BLOCK#SUB#111' })
    expect(items[2]?.Put?.Item).toMatchObject({ pk: 'BLOCK#EMAIL#ab@gmail.com' })
    expect(invites.close).toHaveBeenCalledWith('i1', NOW)
    expect(members.putBlock).not.toHaveBeenCalled()
  })

  it('answers already_blocked when the block exists', async () => {
    const { members, call } = setup()
    members.putBlock.mockResolvedValue(false)
    const res = await call('POST', '/api/admin/blocks', { body: { googleSub: '42' } })
    expect(outcome(res)).toEqual([409, 'already_blocked'])
  })

  it('removes a block, unblocking a blocked member by sub', async () => {
    const { members, call, transactItems } = setup()
    const email = await call('DELETE', `/api/admin/blocks/email/${encodeURIComponent('x@y.test')}`)
    expect(email.statusCode).toBe(200)
    expect(members.deleteBlock).toHaveBeenCalledWith('email', 'x@y.test')
    members.get.mockResolvedValue(member({ status: 'blocked' }))
    const sub = await call('DELETE', '/api/admin/blocks/sub/111')
    expect([sub.statusCode, parse(sub)]).toEqual([200, { ok: true }])
    expect(transactItems()).toHaveLength(3)
    expect(members.deleteBlock).toHaveBeenCalledTimes(1)
    members.deleteBlock.mockResolvedValue(false)
    members.get.mockResolvedValue(undefined)
    expect((await call('DELETE', '/api/admin/blocks/sub/42')).statusCode).toBe(404)
    expect((await call('DELETE', '/api/admin/blocks/other/42')).statusCode).toBe(404)
  })
})

describe('admin member fields and lists', () => {
  it('checks the invite switches', async () => {
    const { members, call } = setup()
    const path = '/api/admin/members/111'
    const tooMany = await call('PATCH', path, { body: { extraInvites: 95 } })
    expect(outcome(tooMany)).toEqual([400, 'invalid_request'])
    members.setAdminFields.mockResolvedValue(member({ extraInvites: 2, invitesOff: 'admin' }))
    const ok = await call('PATCH', path, { body: { extraInvites: 2, invitesOff: true } })
    expect(ok.statusCode).toBe(200)
    expect(members.setAdminFields).toHaveBeenCalledWith('111', {
      extraInvites: 2,
      invitesOff: true,
    })
    expect(outcome(await call('PATCH', path, { body: {} }))).toEqual([400, 'invalid_request'])
    members.setAdminFields.mockResolvedValue(undefined)
    expect((await call('PATCH', path, { body: { invitesOff: false } })).statusCode).toBe(404)
  })

  it('lists members by status and rejects a bad status or cursor', async () => {
    const { members, call } = setup()
    members.listByStatus.mockResolvedValue({ members: [member()], nextKey: INDEX_KEY('active') })
    const res = await call('GET', '/api/admin/members')
    expect(res.statusCode).toBe(200)
    expect(members.listByStatus).toHaveBeenCalledWith('active', undefined, {})
    const cursor = parse(res).nextCursor as string
    members.countByStatus.mockClear()
    const next = await call('GET', '/api/admin/members', { query: { cursor } })
    expect(members.listByStatus).toHaveBeenLastCalledWith('active', INDEX_KEY('active'), {})
    expect(members.countByStatus).not.toHaveBeenCalled()
    expect(parse(next)).not.toHaveProperty('counts')
    const wrong = await call('GET', '/api/admin/members', { query: { status: 'blocked', cursor } })
    expect(outcome(wrong)).toEqual([400, 'invalid_request'])
    const bad = await call('GET', '/api/admin/members', { query: { status: 'gone' } })
    expect(outcome(bad)).toEqual([400, 'invalid_request'])
  })

  it('maps via and q, counts the first batch and names the inviter', async () => {
    const { members, call } = setup()
    members.countByStatus.mockImplementation((status: string) =>
      Promise.resolve(status === 'active' ? 3 : status === 'blocked' ? 2 : 1),
    )
    members.listByStatus.mockResolvedValue({ members: [member({ invitedBy: '111' })] })
    members.profiles.mockResolvedValue(new Map([['111', { email: 'b@x.test', name: 'Bo' }]]))
    const res = await call('GET', '/api/admin/members', { query: { q: ' Sara ', via: 'invite' } })
    expect(members.listByStatus).toHaveBeenCalledWith('active', undefined, {
      via: 'invite',
      q: 'sara',
    })
    expect(members.profiles).toHaveBeenCalledWith(['111'])
    expect(parse(res)).toMatchObject({
      counts: { active: 3, blocked: 2, deleted: 1 },
      items: [{ inviter: { email: 'b@x.test', name: 'Bo' } }],
    })
    const bad = await call('GET', '/api/admin/members', { query: { via: 'friend' } })
    expect(outcome(bad)).toEqual([400, 'invalid_request'])
  })

  it("shows who invited a member, with the inviter's name and picture", async () => {
    const { members, call } = setup()
    members.get.mockResolvedValue({ ...member(), invitedBy: '222' })
    members.profiles.mockResolvedValue(
      new Map([
        ['222', { email: 'b@x.test', name: 'Bo', picture: 'https://lh3.googleusercontent.com/a' }],
      ]),
    )
    const res = await call('GET', '/api/admin/members/111')
    expect(members.profiles).toHaveBeenCalledWith(['222'])
    expect(parse(res)).toMatchObject({
      inviter: {
        googleSub: '222',
        email: 'b@x.test',
        name: 'Bo',
        picture: 'https://lh3.googleusercontent.com/a',
      },
    })
  })

  it('adds the blocked member name and picture to account blocks', async () => {
    const { members, call } = setup()
    members.listBlocks.mockResolvedValue({
      blocks: [
        { kind: 'sub', googleSub: '222', blockedAt: 'x' },
        { kind: 'email', emailNorm: 'c@x.test', blockedAt: 'y' },
      ],
    })
    members.profiles.mockResolvedValue(new Map([['222', { email: 'b@x.test', name: 'Bo' }]]))
    const res = await call('GET', '/api/admin/blocks')
    expect(members.profiles).toHaveBeenCalledWith(['222'])
    expect((parse(res) as { items: unknown[] }).items).toEqual([
      { kind: 'sub', googleSub: '222', blockedAt: 'x', name: 'Bo' },
      { kind: 'email', emailNorm: 'c@x.test', blockedAt: 'y' },
    ])
  })

  it('maps block list filters and rejects bad ones', async () => {
    const { members, call } = setup()
    const key = { pk: 'BLOCK#SUB#1', sk: 'BLOCK', gsi1pk: 'BLOCKS', gsi1sk: 'x#BLOCK#SUB#1' }
    members.listBlocks.mockResolvedValue({ blocks: [], nextKey: key })
    const res = await call('GET', '/api/admin/blocks', { query: { kind: 'sub', q: 'Spam' } })
    expect(members.listBlocks).toHaveBeenCalledWith({ kind: 'sub', q: 'spam' }, undefined)
    const cursor = parse(res).nextCursor as string
    await call('GET', '/api/admin/blocks', { query: { cursor } })
    expect(members.listBlocks).toHaveBeenLastCalledWith({}, key)
    const kind = await call('GET', '/api/admin/blocks', { query: { kind: 'other' } })
    expect(outcome(kind)).toEqual([400, 'invalid_request'])
    const foreign = encodeIndexCursor(INDEX_KEY('active'))
    const wrong = await call('GET', '/api/admin/blocks', { query: { cursor: foreign } })
    expect(outcome(wrong)).toEqual([400, 'invalid_request'])
  })

  it('shows one member with their activity and no invite list', async () => {
    const { members, invites, call } = setup()
    expect((await call('GET', '/api/admin/members/111')).statusCode).toBe(404)
    members.get.mockResolvedValue(member())
    const res = await call('GET', '/api/admin/members/111')
    expect(parse(res)).toEqual({
      member: member(),
      activity: {
        links: 0,
        links7d: 0,
        linksToday: 0,
        flaggedLinks: 0,
        invitesSent: 0,
        invites7d: 0,
        invitesWaiting: 0,
        invitesAccepted: 0,
      },
    })
    expect(invites.listByInviter).not.toHaveBeenCalled()
  })
})

describe("admin member's links and invites", () => {
  const LINK_KEY = (owner: string) => ({
    pk: 'LINK#abc',
    sk: 'LINK',
    gsi1pk: `OWNER#${owner}`,
    gsi1sk: 'x',
  })
  const INVITE_KEY = (inviter: string) => ({
    pk: 'INVITE#i1',
    sk: 'INVITE',
    gsi1pk: `INVITER#${inviter}`,
    gsi1sk: 'x',
  })

  it("maps the links filters and pages with the member's own cursor", async () => {
    const { members, links, call } = setup()
    members.get.mockResolvedValue(member())
    links.ownerLinks.mockResolvedValue({ links: [], nextKey: LINK_KEY('111') })
    const res = await call('GET', '/api/admin/members/111/links', { query: { status: 'hold' } })
    expect(links.ownerLinks).toHaveBeenCalledWith(
      '111',
      { status: 'hold', q: undefined, deleted: false },
      undefined,
    )
    const cursor = parse(res).nextCursor as string
    expect(parse(res).items).toEqual([])
    await call('GET', '/api/admin/members/111/links', {
      query: { cursor, q: 'Shop', deleted: '1' },
    })
    expect(links.ownerLinks).toHaveBeenLastCalledWith(
      '111',
      { status: undefined, q: 'shop', deleted: true },
      LINK_KEY('111'),
    )
  })

  it('adds the restore deadline to a deleted link', async () => {
    const { members, links, call } = setup()
    members.get.mockResolvedValue(member())
    const deletedAt = '2026-12-01T00:00:00.000Z'
    links.ownerLinks.mockResolvedValue({
      links: [{ code: 'abc', deletedAt }, { code: 'def' }],
    })
    const res = await call('GET', '/api/admin/members/111/links', { query: { deleted: '1' } })
    const until = Date.parse(deletedAt) + settings.limits.deletedLinkRecoveryDays * DAY
    expect(parse(res)).toEqual({
      items: [
        { code: 'abc', deletedAt, restoreUntil: new Date(until).toISOString() },
        { code: 'def' },
      ],
      nextCursor: null,
    })
  })

  it('rejects bad links params and a cursor from another list', async () => {
    const { members, links, call } = setup()
    members.get.mockResolvedValue(member())
    const path = '/api/admin/members/111/links'
    for (const query of [
      { status: 'gone' },
      { deleted: 'yes' },
      { q: 'a' },
      { cursor: encodeIndexCursor(LINK_KEY('222')) },
      { cursor: 'not a cursor' },
    ]) {
      expect(outcome(await call('GET', path, { query }))).toEqual([400, 'invalid_request'])
    }
    expect(links.ownerLinks).not.toHaveBeenCalled()
  })

  it('lists the invites a member sent by state, with views against now', async () => {
    const { members, invites, call } = setup()
    members.get.mockResolvedValue(member())
    const stale = { ...invite('i1', 'open'), expiresAt: NOW - 1 }
    invites.listByInviter.mockResolvedValue({ invites: [stale], nextKey: INVITE_KEY('111') })
    const res = await call('GET', '/api/admin/members/111/invites', {
      query: { state: 'expired' },
    })
    expect(invites.listByInviter).toHaveBeenCalledWith('111', undefined, {
      state: 'expired',
      q: undefined,
      now: NOW,
    })
    expect(parse(res)).toMatchObject({
      items: [{ inviteId: 'i1', state: 'expired' }],
      nextCursor: encodeIndexCursor(INVITE_KEY('111')),
    })
    const cursor = parse(res).nextCursor as string
    await call('GET', '/api/admin/members/111/invites', { query: { cursor, q: 'B@X' } })
    expect(invites.listByInviter).toHaveBeenLastCalledWith('111', INVITE_KEY('111'), {
      state: undefined,
      q: 'b@x',
      now: NOW,
    })
  })

  it('names who accepted a member invite by email and name, whatever their status', async () => {
    const { members, invites, call } = setup()
    members.get.mockResolvedValue(member())
    invites.listByInviter.mockResolvedValue({
      invites: [invite('i1', 'accepted'), invite('i2', 'accepted'), invite('i3', 'open')],
    })
    members.profiles.mockResolvedValue(
      new Map([
        [
          '222',
          { email: 'b@example.com', name: 'Bo', picture: 'https://p.test/b', status: 'blocked' },
        ],
      ]),
    )
    const res = await call('GET', '/api/admin/members/111/invites')
    expect(members.profiles).toHaveBeenCalledTimes(1)
    expect(members.profiles).toHaveBeenCalledWith(['222'])
    const items = parse(res).items as Record<string, unknown>[]
    expect(items.map((item) => item.acceptedByProfile)).toEqual([
      { email: 'b@example.com', name: 'Bo' },
      { email: 'b@example.com', name: 'Bo' },
      undefined,
    ])
  })

  it('skips the profile read when no member invite was accepted', async () => {
    const { members, invites, call } = setup()
    members.get.mockResolvedValue(member())
    invites.listByInviter.mockResolvedValue({ invites: [invite('i1', 'open')] })
    await call('GET', '/api/admin/members/111/invites')
    expect(members.profiles).not.toHaveBeenCalled()
  })

  it('rejects bad invites params and a cursor from another list', async () => {
    const { members, invites, call } = setup()
    members.get.mockResolvedValue(member())
    const path = '/api/admin/members/111/invites'
    for (const query of [
      { state: 'open' },
      { cursor: encodeIndexCursor(INVITE_KEY('222')) },
      { cursor: encodeIndexCursor(LINK_KEY('111')) },
    ]) {
      expect(outcome(await call('GET', path, { query }))).toEqual([400, 'invalid_request'])
    }
    expect(invites.listByInviter).not.toHaveBeenCalled()
  })

  it('answers 404 for an unknown member and 405 for other methods', async () => {
    const { members, links, invites, call } = setup()
    const owner = { cursor: encodeIndexCursor(LINK_KEY('222')) }
    for (const action of ['links', 'invites']) {
      const path = `/api/admin/members/111/${action}`
      expect(outcome(await call('GET', path))).toEqual([404, 'not_found'])
      expect(outcome(await call('POST', path))).toEqual([405, 'method_not_allowed'])
    }
    members.get.mockResolvedValue(member())
    const wrong = await call('GET', '/api/admin/members/111/links', { query: owner })
    expect(outcome(wrong)).toEqual([400, 'invalid_request'])
    expect(links.ownerLinks).not.toHaveBeenCalled()
    expect(invites.listByInviter).not.toHaveBeenCalled()
  })
})

describe('ending connections', () => {
  const GRANT = { pk: 'MCPGRANT#g1', sk: 'GRANT', grantId: 'g1', googleSub: '42', slot: 0 }
  const GRANT_KEY = { pk: 'MCPGRANT#g1', sk: 'GRANT' }

  const queryPk = (command: DocCommand) =>
    command instanceof QueryCommand
      ? (command.input.ExpressionAttributeValues?.[':pk'] as unknown)
      : undefined

  function grantSend(send: Send, fail = false) {
    send.mockImplementation((command: DocCommand) => {
      if (command instanceof QueryCommand) {
        if (fail) return Promise.reject(new Error('boom'))
        return Promise.resolve({ Items: queryPk(command) === 'MCPGRANTS#42' ? [GRANT] : [] })
      }
      if (command instanceof DeleteCommand && command.input.Key?.pk === GRANT.pk) {
        return Promise.resolve({ Attributes: GRANT })
      }
      return Promise.resolve({})
    })
  }

  function expectGrantRevoked(send: Send) {
    const commands = send.mock.calls.map(([command]) => command)
    const slotQuery = commands.find((c) => queryPk(c) === 'MEMBER#42') as QueryCommand
    expect(slotQuery.input.ConsistentRead).toBe(true)
    expect(commands.some((c) => queryPk(c) === 'MCPGRANTS#42')).toBe(true)
    const deleted = commands.filter((c) => c instanceof DeleteCommand)
    expect(deleted.map((c) => c.input.Key)).toContainEqual(GRANT_KEY)
  }

  const grantDeleteOrder = (send: Send) =>
    send.mock.invocationCallOrder[
      send.mock.calls.findIndex(
        ([command]) => command instanceof DeleteCommand && command.input.Key?.pk === GRANT.pk,
      )
    ] ?? Infinity

  const blocked42 = () => member({ googleSub: '42', status: 'blocked', blockedAt: NOW_ISO })

  it('revokes the grants of a member the admin blocks', async () => {
    const { members, send, call } = setup()
    members.get.mockResolvedValue(member({ googleSub: '42' }))
    grantSend(send)
    expect((await call('POST', '/api/admin/members/42/block')).statusCode).toBe(200)
    expectGrantRevoked(send)
  })

  it('revokes the grants of a member the admin deletes', async () => {
    const { members, send, call } = setup()
    members.setStatus.mockResolvedValue(member({ googleSub: '42', status: 'deleted' }))
    grantSend(send)
    expect((await call('DELETE', '/api/admin/members/42')).statusCode).toBe(200)
    expectGrantRevoked(send)
  })

  it('revokes the grants of a member who deletes their account', async () => {
    const { members, send, call } = setup()
    members.setStatus.mockResolvedValue(member({ googleSub: '42', status: 'deleted' }))
    grantSend(send)
    const res = await call('DELETE', '/api/account', { actor: memberActor({ googleSub: '42' }) })
    expect(res.statusCode).toBe(200)
    expectGrantRevoked(send)
  })

  it('revokes the grants of a member blocked by email at sign-in', async () => {
    const send = vi.fn<(command: DocCommand) => Promise<object>>()
    grantSend(send)
    const { blockAtSignIn } = memberBlocker({
      members: { get: vi.fn() } as never,
      invites: { listByInviter: vi.fn().mockResolvedValue({ invites: [] }) } as never,
      tableName: 'data',
      send,
      now: () => NOW,
    })
    const found = { kind: 'email' as const, value: 'ab@gmail.com' }
    expect(await blockAtSignIn(member({ googleSub: '42' }), [found])).toBe(true)
    expectGrantRevoked(send)
  })

  it('still blocks when the cleanup fails, and logs it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { members, send, call } = setup()
    members.get.mockResolvedValue(member({ googleSub: '42' }))
    grantSend(send, true)
    expect((await call('POST', '/api/admin/members/42/block')).statusCode).toBe(200)
    expect(error).toHaveBeenCalledWith('Connections not closed', { error: 'Error' })
    error.mockRestore()
  })

  it('unblocks only once the old grants are gone', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { members, send, call } = setup()
    members.get.mockResolvedValue(member({ googleSub: '42' }))
    grantSend(send, true)
    expect((await call('POST', '/api/admin/members/42/block')).statusCode).toBe(200)

    send.mockClear()
    members.get.mockResolvedValue(blocked42())
    const busy = await call('POST', '/api/admin/members/42/unblock')
    expect(outcome(busy)).toEqual([503, 'busy'])
    expect(send.mock.calls.some(([command]) => isTransact(command))).toBe(false)

    send.mockClear()
    grantSend(send)
    const ok = await call('POST', '/api/admin/members/42/unblock')
    expect(ok.statusCode).toBe(200)
    const transactAt = send.mock.calls.findIndex(([command]) => isTransact(command))
    expect(grantDeleteOrder(send)).toBeLessThan(send.mock.invocationCallOrder[transactAt] ?? 0)
    error.mockRestore()
  })

  it("leaves an active member's grants alone when asked to unblock them", async () => {
    const { members, send, call } = setup()
    members.get.mockResolvedValue(member({ googleSub: '42' }))
    grantSend(send)
    const res = await call('POST', '/api/admin/members/42/unblock')
    expect(outcome(res)).toEqual([409, 'not_blocked'])
    expect(send).not.toHaveBeenCalled()
  })

  it('removes a sub block only once the old grants are gone', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { members, send, call } = setup()
    members.get.mockResolvedValue(blocked42())
    grantSend(send, true)
    expect(outcome(await call('DELETE', '/api/admin/blocks/sub/42'))).toEqual([503, 'busy'])
    expect(send.mock.calls.some(([command]) => isTransact(command))).toBe(false)
    error.mockRestore()
  })

  it('restores a self-deleted account only once the old grants are gone', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { members, send, call } = setup()
    const deletedAt = new Date(NOW - DAY).toISOString()
    const actor = memberActor({
      googleSub: '42',
      state: 'deleted',
      restoreUntil: NOW + 6 * DAY,
      member: member({ googleSub: '42', status: 'deleted', deletedAt, deletedBy: 'self' }),
    })
    members.restoreSelfDeleted.mockResolvedValue(member({ googleSub: '42' }))
    grantSend(send, true)
    const busy = await call('POST', '/api/account/restore', { actor })
    expect(outcome(busy)).toEqual([503, 'busy'])
    expect(members.restoreSelfDeleted).not.toHaveBeenCalled()

    grantSend(send)
    const ok = await call('POST', '/api/account/restore', { actor })
    expect(ok.statusCode).toBe(200)
    expect(grantDeleteOrder(send)).toBeLessThan(
      members.restoreSelfDeleted.mock.invocationCallOrder[0] ?? 0,
    )
    error.mockRestore()
  })
})
