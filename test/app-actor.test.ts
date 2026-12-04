import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import { createActorResolver } from '../functions/app/actor.js'
import type { IdClaims } from '../functions/app/id-token.js'
import type {
  BlockItem,
  BlockKind,
  MemberItem,
  MemberStore,
} from '../functions/app/member-store.js'
import type { RequestItem } from '../functions/app/request-store.js'
import { settingsFromConfig, type RuntimeSettings } from '../src/shared/settings.js'

const config = loadConfig('test/fixtures/deploy.json')
const base = settingsFromConfig(config, { app: `app.${config.domain}` })
const settings: RuntimeSettings = {
  ...base,
  limits: { ...base.limits, deletedAccountRecoveryDays: 7 },
}
const ADMIN = { email: 'ops@example.com', googleSub: '1234567890' }
const ADMIN_CLAIMS: IdClaims = {
  sub: 'sub-1',
  email: 'Ops@Example.com',
  emailVerified: true,
  googleSub: '1234567890',
  hd: null,
}
const CLAIMS: IdClaims = {
  sub: 'sub-2',
  email: 'A@x.test',
  emailVerified: true,
  googleSub: '555',
  hd: null,
}

function member(extra: Partial<MemberItem> = {}): MemberItem {
  return {
    googleSub: '555',
    email: 'a@x.test',
    emailNorm: 'a@x.test',
    status: 'active',
    joinedAt: '2026-11-01T00:00:00.000Z',
    via: 'invite',
    addr: 'dig',
    ...extra,
  }
}

function setup(
  items: { member?: MemberItem; blocks?: Record<string, BlockItem>; request?: RequestItem } = {},
  now = 0,
) {
  const blocks = items.blocks ?? {}
  const unused = () => Promise.reject(new Error('not used'))
  const members = {
    get: vi.fn((googleSub: string) =>
      Promise.resolve(items.member?.googleSub === googleSub ? items.member : undefined),
    ),
    getBlock: vi.fn((kind: BlockKind, value: string) =>
      Promise.resolve(blocks[`${kind}:${value}`]),
    ),
    setStatus: vi.fn(unused),
    restoreSelfDeleted: vi.fn(unused),
    setAdminFields: vi.fn(unused),
    listByStatus: vi.fn(unused),
    countByStatus: vi.fn(unused),
    putBlock: vi.fn(unused),
    deleteBlock: vi.fn(unused),
    listBlocks: vi.fn(unused),
    updateProfile: vi.fn(unused),
    profiles: vi.fn(unused),
  } satisfies MemberStore
  const requests = {
    get: vi.fn((googleSub: string) =>
      Promise.resolve(items.request?.googleSub === googleSub ? items.request : undefined),
    ),
  }
  const blockMember = vi.fn(() => Promise.resolve(true))
  const resolve = createActorResolver({
    admin: ADMIN,
    members,
    requests,
    settings,
    now: () => now,
    blockMember,
  })
  return { members, resolve, blockMember }
}

const CREATED = '2026-11-01T00:00:00.000Z'

function request(extra: Partial<RequestItem> = {}): RequestItem {
  return {
    googleSub: '555',
    email: 'A@x.test',
    emailNorm: 'a@x.test',
    reason: 'Friend of Sam',
    state: 'pending',
    createdAt: CREATED,
    expiresAt: 2000,
    ttl: 2,
    ...extra,
  }
}

describe('createActorResolver', () => {
  it('makes the admin a member with no member item', async () => {
    const { resolve } = setup()
    const actor = await resolve(ADMIN_CLAIMS)
    expect(actor).toMatchObject({
      state: 'member',
      isAdmin: true,
      googleSub: '1234567890',
      emailNorm: 'ops@example.com',
    })
    expect(actor?.member).toBeUndefined()
  })

  it('keeps the admin a member even with a block item', async () => {
    const block: BlockItem = { kind: 'sub', googleSub: '1234567890', createdAt: CREATED }
    const { resolve } = setup({ blocks: { 'sub:1234567890': block } })
    expect(await resolve(ADMIN_CLAIMS)).toMatchObject({ state: 'member', isAdmin: true })
  })

  it('maps an active member to member', async () => {
    const { resolve } = setup({ member: member() })
    const actor = await resolve(CLAIMS)
    expect(actor).toMatchObject({ state: 'member', isAdmin: false, member: member() })
  })

  it('maps a blocked member to blocked', async () => {
    const { resolve } = setup({ member: member({ status: 'blocked' }) })
    expect((await resolve(CLAIMS))?.state).toBe('blocked')
  })

  it('blocks an active member with a BLOCK#SUB item', async () => {
    const block: BlockItem = { kind: 'sub', googleSub: '555', createdAt: CREATED }
    const { resolve } = setup({ member: member(), blocks: { 'sub:555': block } })
    expect((await resolve(CLAIMS))?.state).toBe('blocked')
  })

  it('blocks the profile of an active member whose sign-in email is blocked', async () => {
    const block: BlockItem = {
      kind: 'email',
      emailNorm: 'a@x.test',
      reason: 'spam',
      createdAt: CREATED,
    }
    const { resolve, blockMember } = setup({
      member: member(),
      blocks: { 'email:a@x.test': block },
    })
    expect((await resolve(CLAIMS))?.state).toBe('blocked')
    expect(blockMember).toHaveBeenCalledWith(member(), [
      { kind: 'email', value: 'a@x.test', reason: 'spam' },
    ])
  })

  it('passes every block found, the triggering one first', async () => {
    const sub: BlockItem = { kind: 'sub', googleSub: '555', reason: 'spam', createdAt: CREATED }
    const email: BlockItem = { kind: 'email', emailNorm: 'a@x.test', createdAt: CREATED }
    const joined = member({ email: 'old@x.test', emailNorm: 'old@x.test' })
    const { resolve, blockMember } = setup({
      member: joined,
      blocks: { 'sub:555': sub, 'email:a@x.test': email },
    })
    expect((await resolve(CLAIMS))?.state).toBe('blocked')
    expect(blockMember).toHaveBeenCalledWith(joined, [
      { kind: 'sub', value: '555', reason: 'spam' },
      { kind: 'email', value: 'a@x.test' },
    ])
  })

  it('keeps a member whose triggering block was removed meanwhile', async () => {
    const block: BlockItem = { kind: 'sub', googleSub: '555', createdAt: CREATED }
    const { resolve, blockMember } = setup({ member: member(), blocks: { 'sub:555': block } })
    blockMember.mockResolvedValue(false)
    expect((await resolve(CLAIMS))?.state).toBe('member')
  })

  it('blocks the profile when the stored email is blocked after a Google email change', async () => {
    const block: BlockItem = { kind: 'email', emailNorm: 'old@x.test', createdAt: CREATED }
    const joined = member({ email: 'old@x.test', emailNorm: 'old@x.test' })
    const { members, resolve, blockMember } = setup({
      member: joined,
      blocks: { 'email:old@x.test': block },
    })
    expect((await resolve(CLAIMS))?.state).toBe('blocked')
    expect(members.getBlock).toHaveBeenCalledWith('email', 'old@x.test')
    expect(blockMember).toHaveBeenCalledWith(joined, [{ kind: 'email', value: 'old@x.test' }])
  })

  it('leaves a profile alone when it is not active', async () => {
    const block: BlockItem = { kind: 'email', emailNorm: 'a@x.test', createdAt: CREATED }
    const blocks = { 'email:a@x.test': block }
    for (const status of ['blocked', 'deleted'] as const) {
      const { resolve, blockMember } = setup({ member: member({ status }), blocks })
      expect((await resolve(CLAIMS))?.state).toBe('blocked')
      expect(blockMember).not.toHaveBeenCalled()
    }
  })

  it('blocks a deleted member with a BLOCK#SUB item, so it cannot restore', async () => {
    const block: BlockItem = { kind: 'sub', googleSub: '555', createdAt: CREATED }
    const deleted = member({ status: 'deleted', deletedAt: CREATED, deletedBy: 'self' })
    const { resolve } = setup({ member: deleted, blocks: { 'sub:555': block } })
    expect((await resolve(CLAIMS))?.state).toBe('blocked')
  })

  it('blocks a stranger by verified email', async () => {
    const block: BlockItem = { kind: 'email', emailNorm: 'a@x.test', createdAt: CREATED }
    const { members, resolve } = setup({ blocks: { 'email:a@x.test': block } })
    expect((await resolve(CLAIMS))?.state).toBe('blocked')
    expect(members.getBlock).toHaveBeenCalledWith('email', 'a@x.test')
  })

  it('skips the email block for an unverified email', async () => {
    const block: BlockItem = { kind: 'email', emailNorm: 'a@x.test', createdAt: CREATED }
    const { members, resolve } = setup({ blocks: { 'email:a@x.test': block } })
    expect((await resolve({ ...CLAIMS, emailVerified: false }))?.state).toBe('stranger')
    expect(members.getBlock).toHaveBeenCalledTimes(1)
    expect(members.getBlock).toHaveBeenCalledWith('sub', '555')
  })

  it('gives no restore deadline when the admin deleted the account', async () => {
    const deleted = member({
      status: 'deleted',
      deletedAt: '2026-12-01T00:00:00.000Z',
      deletedBy: 'admin',
    })
    const { resolve } = setup({ member: deleted })
    const actor = await resolve(CLAIMS)
    expect(actor?.state).toBe('deleted')
    expect(actor).not.toHaveProperty('restoreUntil')
  })

  it('gives a deleted member the restore deadline', async () => {
    const deleted = member({
      status: 'deleted',
      deletedAt: '2026-12-01T00:00:00.000Z',
      deletedBy: 'self',
    })
    const { resolve } = setup({ member: deleted })
    const actor = await resolve(CLAIMS)
    expect(actor?.state).toBe('deleted')
    expect(actor?.restoreUntil).toBe(Date.parse('2026-12-08T00:00:00.000Z'))
  })

  it('makes anyone else a stranger', async () => {
    const { resolve } = setup()
    expect(await resolve(CLAIMS)).toMatchObject({ state: 'stranger', isAdmin: false })
  })

  it('maps an unexpired pending request to pending', async () => {
    const { resolve } = setup({ request: request({ expiresAt: 2000 }) }, 1000)
    expect((await resolve(CLAIMS))?.state).toBe('pending')
  })

  it('maps an expired pending request to stranger', async () => {
    const { resolve } = setup({ request: request({ expiresAt: 1000 }) }, 1000)
    expect((await resolve(CLAIMS))?.state).toBe('stranger')
  })

  it('maps an unexpired rejection to rejected with retryAfter', async () => {
    const rejected = request({ state: 'rejected', expiresAt: 5000 })
    const { resolve } = setup({ request: rejected }, 1000)
    expect(await resolve(CLAIMS)).toMatchObject({ state: 'rejected', retryAfter: 5000 })
  })

  it('resolves no actor without a Google sub', async () => {
    const { members, resolve } = setup()
    expect(await resolve({ ...CLAIMS, googleSub: null })).toBeUndefined()
    expect(members.get).not.toHaveBeenCalled()
  })
})
