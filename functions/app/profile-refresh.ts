import type { Profile } from '../../src/shared/profile.js'
import type { IdClaims } from './id-token.js'
import type { MemberStore } from './member-store.js'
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
  members: Pick<MemberStore, 'updateProfile'>
  requests: Pick<RequestStore, 'updateProfile'>
}

// Stores the name and picture from a sign-in on the person's member record and any request.
export function createProfileRefresher(deps: ProfileRefreshDeps): RefreshProfile {
  return async (claims) => {
    const { googleSub, authTime } = claims
    if (googleSub === null || authTime === undefined) return
    const profile = profileOf(claims)
    await Promise.all([
      deps.members.updateProfile(googleSub, profile, authTime),
      deps.requests.updateProfile(googleSub, profile, authTime),
    ])
  }
}
