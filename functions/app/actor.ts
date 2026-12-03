import { normaliseEmail } from '../../src/shared/email.js'
import type { RuntimeSettings } from '../../src/shared/settings.js'
import { DAY_MS } from '../../src/shared/time.js'
import { isAdmin, type AdminIdentity, type IdClaims } from './id-token.js'
import type { FoundBlock, MemberBlocker } from './account-routes.js'
import type { BlockItem, BlockKind, MemberItem, MemberStore } from './member-store.js'
import type { RequestStore } from './request-store.js'

export type ActorState = 'member' | 'stranger' | 'pending' | 'rejected' | 'blocked' | 'deleted'

export interface Actor {
  claims: IdClaims
  googleSub: string
  emailNorm: string
  isAdmin: boolean
  state: ActorState
  member?: MemberItem
  // Epoch milliseconds.
  retryAfter?: number
  restoreUntil?: number
}

export interface ActorDeps {
  admin: AdminIdentity
  members: MemberStore
  requests: Pick<RequestStore, 'get'>
  settings: RuntimeSettings
  now: () => number
  blockMember: MemberBlocker['blockAtSignIn']
}

function found(kind: BlockKind, value: string, block: BlockItem | undefined): FoundBlock[] {
  if (!block) return []
  return [{ kind, value, ...(block.reason === undefined ? {} : { reason: block.reason }) }]
}

export type ResolveActor = (claims: IdClaims) => Promise<Actor | undefined>

export function createActorResolver(deps: ActorDeps): ResolveActor {
  const { members, requests } = deps

  return async (claims) => {
    const googleSub = claims.googleSub
    if (googleSub === null) return undefined
    const emailNorm = normaliseEmail(claims.email)
    const [member, subBlock, emailBlock, request] = await Promise.all([
      members.get(googleSub),
      members.getBlock('sub', googleSub),
      claims.emailVerified ? members.getBlock('email', emailNorm) : Promise.resolve(undefined),
      requests.get(googleSub),
    ])
    const admin = isAdmin(claims, deps.admin)
    const base = { claims, googleSub, emailNorm, isAdmin: admin, ...(member ? { member } : {}) }

    if (admin) return { ...base, state: 'member' }
    // The member index is eventually consistent and Google emails change, so an email block can
    // miss the profile when it is added; the first sign-in after it finishes the block.
    const storedBlock =
      member && member.emailNorm !== emailNorm
        ? await members.getBlock('email', member.emailNorm)
        : undefined
    const blocks = [
      ...found('sub', googleSub, subBlock),
      ...found('email', emailNorm, emailBlock),
      ...found('email', member?.emailNorm ?? '', storedBlock),
    ]
    let blocked = blocks.length > 0
    const [first, ...rest] = blocks
    if (first && member?.status === 'active') {
      blocked = await deps.blockMember(member, [first, ...rest])
    }
    if (blocked || member?.status === 'blocked') return { ...base, state: 'blocked' }
    if (member?.status === 'active') return { ...base, state: 'member' }
    if (member?.status === 'deleted') {
      if (member.deletedAt === undefined || member.deletedBy === 'admin') {
        return { ...base, state: 'deleted' }
      }
      const recoveryMs = deps.settings.limits.deletedAccountRecoveryDays * DAY_MS
      return { ...base, state: 'deleted', restoreUntil: Date.parse(member.deletedAt) + recoveryMs }
    }
    const now = deps.now()
    if (request && request.expiresAt > now) {
      if (request.state === 'pending') return { ...base, state: 'pending' }
      return { ...base, state: 'rejected', retryAfter: request.expiresAt }
    }
    return { ...base, state: 'stranger' }
  }
}
