import { describe, expect, it, vi } from 'vitest'
import { createGrantCheck } from '../functions/mcp/actor.js'
import { memberPseudonym, type AccessClaims } from '../functions/mcp/tokens.js'
import type { BlockItem, BlockKind, MemberItem } from '../functions/app/member-store.js'
import type { GrantItem } from '../src/shared/mcp-oauth.js'

const NOW = Date.UTC(2026, 11, 5, 10, 0, 0)
const G = 'G'.repeat(22)
const SUB = '1234567890'
const KEY = 'k'.repeat(32)
const JOINED = '2026-01-01T00:00:00.000Z'
const GRANT_CREATED = '2026-06-01T00:00:00.000Z'

const claims = (overrides: Partial<AccessClaims> = {}): AccessClaims => ({
  iss: 'https://mcp.example.com',
  sub: memberPseudonym(KEY, SUB),
  aud: 'https://mcp.example.com/mcp',
  exp: NOW / 1000 + 600,
  iat: NOW / 1000,
  jti: 'J'.repeat(22),
  client_id: `dcr_${'c'.repeat(22)}`,
  grant_id: G,
  ...overrides,
})

const grantItem = (overrides: Partial<GrantItem> = {}): GrantItem =>
  ({
    grantId: G,
    googleSub: SUB,
    createdAt: GRANT_CREATED,
    expiresAt: NOW + 1e6,
    refreshHash: 'h',
    refreshGen: 0,
    ...overrides,
  }) as GrantItem

const memberItem = (overrides: Partial<MemberItem> = {}): MemberItem =>
  ({
    googleSub: SUB,
    email: 'Owner@Example.com',
    emailNorm: 'owner@example.com',
    status: 'active',
    joinedAt: JOINED,
    ...overrides,
  }) as MemberItem

interface Setup {
  grant?: GrantItem | undefined
  member?: MemberItem | undefined
  blocks?: Partial<Record<string, BlockItem>>
}

function setup(options: Setup = {}) {
  let clock = NOW
  let grant = 'grant' in options ? options.grant : grantItem()
  const member = 'member' in options ? options.member : memberItem()
  const blocks = options.blocks ?? {}
  const get = vi.fn(() => Promise.resolve(grant))
  const memberGet = vi.fn(() => Promise.resolve(member))
  const getBlock = vi.fn((kind: BlockKind, value: string) =>
    Promise.resolve(blocks[`${kind}:${value}`]),
  )
  const grantCheck = createGrantCheck({
    grants: { get },
    members: { get: memberGet, getBlock },
    now: () => clock,
  })
  const check = (claims: AccessClaims) => grantCheck(claims, KEY)
  return {
    check,
    get,
    getBlock,
    advance: (ms: number) => {
      clock += ms
    },
    setGrant: (next: GrantItem | undefined) => {
      grant = next
    },
  }
}

const block = (kind: BlockKind): BlockItem => ({ kind, createdAt: '2026-07-01T00:00:00.000Z' })

describe('createGrantCheck', () => {
  it('resolves a live grant of an active member, never as admin', async () => {
    const { check } = setup()
    await expect(check(claims())).resolves.toEqual({ googleSub: SUB, isAdmin: false, grantId: G })
  })

  it.each([
    ['blocked', memberItem({ status: 'blocked' })],
    ['deleted', memberItem({ status: 'deleted' })],
    ['missing', undefined],
  ])('refuses a %s member', async (_name, member) => {
    const { check } = setup({ member })
    await expect(check(claims())).resolves.toBeUndefined()
  })

  it('refuses a member with a sub block', async () => {
    const { check } = setup({ blocks: { [`sub:${SUB}`]: block('sub') } })
    await expect(check(claims())).resolves.toBeUndefined()
  })

  it('refuses a member whose stored email is blocked', async () => {
    const { check, getBlock } = setup({ blocks: { 'email:owner@example.com': block('email') } })
    await expect(check(claims())).resolves.toBeUndefined()
    expect(getBlock).toHaveBeenCalledWith('email', 'owner@example.com')
  })

  it('keeps a grant dead after an unblock when it predates the fence', async () => {
    const { check } = setup({ member: memberItem({ mcpFenceAt: '2026-07-01T00:00:00.000Z' }) })
    await expect(check(claims())).resolves.toBeUndefined()
  })

  it('accepts a grant created after the fence', async () => {
    const { check } = setup({
      grant: grantItem({ createdAt: '2026-08-01T00:00:00.000Z' }),
      member: memberItem({ mcpFenceAt: '2026-07-01T00:00:00.000Z' }),
    })
    await expect(check(claims())).resolves.toEqual({ googleSub: SUB, isAdmin: false, grantId: G })
  })

  it('refuses a grant created before the member joined', async () => {
    const { check } = setup({ grant: grantItem({ createdAt: '2025-12-01T00:00:00.000Z' }) })
    await expect(check(claims())).resolves.toBeUndefined()
  })

  it.each([
    ['another member', memberPseudonym(KEY, '99')],
    ['the raw Google account ID', SUB],
    ['a pseudonym under another key', memberPseudonym('other-key', SUB)],
  ])('refuses claims naming %s', async (_name, sub) => {
    const { check } = setup()
    await expect(check(claims({ sub }))).resolves.toBeUndefined()
  })

  it.each([
    ['expired', grantItem({ expiresAt: NOW })],
    ['missing', undefined],
    ['revoked', grantItem({ refreshHash: undefined })],
  ])('refuses a %s grant', async (_name, grant) => {
    const { check } = setup({ grant })
    await expect(check(claims())).resolves.toBeUndefined()
  })

  it('caches the outcome for 60 seconds', async () => {
    const { check, get, advance } = setup()
    await check(claims())
    advance(59_999)
    await check(claims())
    expect(get).toHaveBeenCalledTimes(1)
    advance(1)
    await check(claims())
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('caches a refusal too', async () => {
    const { check, get } = setup({ grant: undefined })
    await check(claims())
    await expect(check(claims())).resolves.toBeUndefined()
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('refuses a revoked grant on the first call after the cache expires', async () => {
    const { check, advance, setGrant } = setup()
    await expect(check(claims())).resolves.toBeDefined()
    setGrant(undefined)
    advance(30_000)
    await expect(check(claims())).resolves.toBeDefined()
    advance(30_000)
    await expect(check(claims())).resolves.toBeUndefined()
  })
})
