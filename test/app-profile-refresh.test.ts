import { describe, expect, it, vi } from 'vitest'
import type { IdClaims } from '../functions/app/id-token.js'
import type { MemberStore } from '../functions/app/member-store.js'
import { createProfileRefresher } from '../functions/app/profile-refresh.js'
import type { RequestStore } from '../functions/app/request-store.js'

const claims: IdClaims = {
  sub: 'cognito-1',
  email: 'a@x.test',
  emailVerified: true,
  googleSub: '111',
  hd: null,
  name: 'Ann Lee',
  picture: 'https://lh3.googleusercontent.com/a',
  authTime: 1700,
}

function setup() {
  const members = { updateProfile: vi.fn<MemberStore['updateProfile']>(() => Promise.resolve()) }
  const requests = { updateProfile: vi.fn<RequestStore['updateProfile']>(() => Promise.resolve()) }
  return { members, requests, refresh: createProfileRefresher({ members, requests }) }
}

describe('profile refresher', () => {
  it("writes the sign-in's name and picture to the member and any request", async () => {
    const { members, requests, refresh } = setup()
    await refresh(claims)
    const profile = { name: 'Ann Lee', picture: 'https://lh3.googleusercontent.com/a' }
    expect(members.updateProfile).toHaveBeenCalledWith('111', profile, 1700)
    expect(requests.updateProfile).toHaveBeenCalledWith('111', profile, 1700)
  })

  it('sends no name or picture the sign-in did not have', async () => {
    const { members, refresh } = setup()
    await refresh({ ...claims, name: undefined, picture: undefined })
    expect(members.updateProfile).toHaveBeenCalledWith('111', {}, 1700)
  })

  it('writes nothing without a Google account ID or a sign-in time', async () => {
    const { members, requests, refresh } = setup()
    await refresh({ ...claims, googleSub: null })
    await refresh({ ...claims, authTime: undefined })
    expect(members.updateProfile).not.toHaveBeenCalled()
    expect(requests.updateProfile).not.toHaveBeenCalled()
  })
})
