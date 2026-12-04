import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { addressDigest, type LoadAddressKey } from '../../src/shared/address-key.js'
import { normaliseEmail } from '../../src/shared/email.js'
import type { Profile } from '../../src/shared/profile.js'
import { isAdmin, type AdminIdentity, type IdClaims } from './id-token.js'
import { memberMark, memberPut, type MemberItem, type MemberStore } from './member-store.js'
import type { RequestStore } from './request-store.js'

// The name, picture and sign-in time a sign-in gives a new member or request.
export function claimProfile(claims: IdClaims): Profile & { profileAt?: number } {
  return {
    ...profileOf(claims),
    ...(claims.authTime === undefined ? {} : { profileAt: claims.authTime }),
  }
}

function profileOf(claims: IdClaims): Profile {
  return {
    ...(claims.name === undefined ? {} : { name: claims.name }),
    ...(claims.picture === undefined ? {} : { picture: claims.picture }),
  }
}

export type RefreshProfile = (claims: IdClaims) => Promise<void>

interface ProfileRefreshDeps {
  members: Pick<MemberStore, 'get' | 'updateProfile'>
  requests: Pick<RequestStore, 'updateProfile' | 'getAddr' | 'transact'>
  admin: AdminIdentity
  loadAddressKey: LoadAddressKey
  tableName: string
  now: () => number
}

// Stores the name and picture from a sign-in on the person's member record and any request,
// and gives the admin a member record on the first sign-in without one.
export function createProfileRefresher(deps: ProfileRefreshDeps): RefreshProfile {
  return async (claims) => {
    const { googleSub, authTime } = claims
    if (googleSub === null || authTime === undefined) return
    const profile = profileOf(claims)
    await Promise.all([
      isAdmin(claims, deps.admin) ? createAdminMember(deps, claims, googleSub) : undefined,
      deps.members.updateProfile(googleSub, profile, authTime),
      deps.requests.updateProfile(googleSub, profile, authTime),
    ])
  }
}

// The put fails at index 0 when a concurrent sign-in already made the record.
async function createAdminMember(
  deps: ProfileRefreshDeps,
  claims: IdClaims,
  googleSub: string,
): Promise<void> {
  if (await deps.members.get(googleSub)) return
  const emailNorm = normaliseEmail(claims.email)
  const digest = addressDigest(await deps.loadAddressKey(), emailNorm)
  const addr = await deps.requests.getAddr(digest)
  const taken = addr?.memberSub !== undefined && addr.memberSub !== googleSub
  if (taken || addr?.liveInvite !== undefined || addr?.memoryUntil !== undefined) {
    console.warn('Admin member record not created: address record in use')
    return
  }
  const member: MemberItem = {
    googleSub,
    email: claims.email,
    emailNorm,
    status: 'active',
    joinedAt: new Date(deps.now()).toISOString(),
    via: 'admin',
    addr: digest,
    ...claimProfile(claims),
  }
  try {
    await deps.requests.transact([
      memberPut(deps.tableName, member),
      memberMark(deps.tableName, digest, googleSub),
    ])
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)) throw error
    if (error.CancellationReasons?.[0]?.Code !== 'ConditionalCheckFailed') throw error
  }
}
