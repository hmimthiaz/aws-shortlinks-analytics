import { grantFenced, type GrantStore } from '../app/grant-store.js'
import type { MemberStore } from '../app/member-store.js'
import { TtlCache } from '../redirect/cache.js'
import { memberPseudonym, type AccessClaims } from './tokens.js'

export interface McpActor {
  googleSub: string
  isAdmin: false
  grantId: string
}

export interface GrantCheckDeps {
  grants: Pick<GrantStore, 'get'>
  members: Pick<MemberStore, 'get' | 'getBlock'>
  now: () => number
  ttlMs?: number
}

const DEFAULT_TTL_MS = 60_000
const MAX_ENTRIES = 5_000

// The MCP caller is always a plain member, the admin included, and only while the grant is live.
export function createGrantCheck(
  deps: GrantCheckDeps,
): (claims: AccessClaims, key: string) => Promise<McpActor | undefined> {
  const { grants, members, now } = deps
  const cache = new TtlCache<McpActor | undefined>(deps.ttlMs ?? DEFAULT_TTL_MS, MAX_ENTRIES, now)

  async function resolve(claims: AccessClaims, key: string): Promise<McpActor | undefined> {
    const grant = await grants.get(claims.grant_id)
    if (!grant || memberPseudonym(key, grant.googleSub) !== claims.sub) return undefined
    if (grant.expiresAt <= now() || grant.refreshHash === undefined) return undefined
    const [member, subBlock] = await Promise.all([
      members.get(grant.googleSub),
      members.getBlock('sub', grant.googleSub),
    ])
    if (member?.status !== 'active' || subBlock) return undefined
    if (grantFenced(grant.createdAt, member)) return undefined
    if (await members.getBlock('email', member.emailNorm)) return undefined
    return { googleSub: grant.googleSub, isAdmin: false, grantId: grant.grantId }
  }

  return async (claims, key) => {
    const cached = cache.get(claims.grant_id)
    if (cached) return cached.value
    const actor = await resolve(claims, key)
    cache.set(claims.grant_id, actor)
    return actor
  }
}
