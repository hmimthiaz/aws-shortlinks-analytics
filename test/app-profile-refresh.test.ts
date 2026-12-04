import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { IdClaims } from '../functions/app/id-token.js'
import type { MemberItem, MemberStore } from '../functions/app/member-store.js'
import { createProfileRefresher } from '../functions/app/profile-refresh.js'
import type { AddrItem, RequestStore } from '../functions/app/request-store.js'
import { addressDigest } from '../src/shared/address-key.js'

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

const ADMIN = { email: 'A@x.test', googleSub: '111' }
const NOW = Date.parse('2026-12-04T10:00:00.000Z')
const DIGEST = addressDigest('key', 'a@x.test')

function setup(opts: { member?: MemberItem; addr?: AddrItem; transact?: Error } = {}) {
  const members = {
    get: vi.fn<MemberStore['get']>(() => Promise.resolve(opts.member)),
    updateProfile: vi.fn<MemberStore['updateProfile']>(() => Promise.resolve()),
  }
  const requests = {
    updateProfile: vi.fn<RequestStore['updateProfile']>(() => Promise.resolve()),
    getAddr: vi.fn<RequestStore['getAddr']>(() => Promise.resolve(opts.addr)),
    transact: vi.fn<RequestStore['transact']>(() =>
      opts.transact ? Promise.reject(opts.transact) : Promise.resolve(),
    ),
  }
  const refresh = createProfileRefresher({
    members,
    requests,
    admin: ADMIN,
    loadAddressKey: () => Promise.resolve('key'),
    tableName: 'T',
    now: () => NOW,
  })
  return { members, requests, refresh }
}

function cancelled(...codes: string[]) {
  return new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  })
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

describe('admin member record', () => {
  it("creates the admin's record with name and picture, and marks the address", async () => {
    const { requests, refresh } = setup()
    await refresh(claims)
    expect(requests.getAddr).toHaveBeenCalledWith(DIGEST)
    expect(requests.transact).toHaveBeenCalledTimes(1)
    const [put, mark] = requests.transact.mock.calls[0]?.[0] ?? []
    expect(put?.Put?.ConditionExpression).toBe('attribute_not_exists(pk)')
    expect(put?.Put?.Item).toMatchObject({
      pk: 'MEMBER#111',
      googleSub: '111',
      email: 'a@x.test',
      emailNorm: 'a@x.test',
      status: 'active',
      joinedAt: '2026-12-04T10:00:00.000Z',
      via: 'admin',
      addr: DIGEST,
      name: 'Ann Lee',
      picture: 'https://lh3.googleusercontent.com/a',
      profileAt: 1700,
    })
    expect(put?.Put?.Item).toHaveProperty('gsi1pk')
    expect(put?.Put?.Item).toHaveProperty('search')
    expect(put?.Put?.Item).toHaveProperty('nameSearch')
    expect(mark?.Update?.ExpressionAttributeValues).toMatchObject({ ':sub': '111' })
  })

  it('marks an address this admin already holds', async () => {
    const { requests, refresh } = setup({ addr: { memberSub: '111' } })
    await refresh(claims)
    expect(requests.transact).toHaveBeenCalledTimes(1)
  })

  it('writes nothing more when the record exists', async () => {
    const member = { googleSub: '111' } as MemberItem
    const { requests, refresh } = setup({ member })
    await refresh(claims)
    expect(requests.getAddr).not.toHaveBeenCalled()
    expect(requests.transact).not.toHaveBeenCalled()
  })

  it('ignores a record a concurrent sign-in made', async () => {
    const { requests, refresh } = setup({ transact: cancelled('ConditionalCheckFailed', 'None') })
    await expect(refresh(claims)).resolves.toBeUndefined()
    expect(requests.transact).toHaveBeenCalledTimes(1)
  })

  it('never creates a record for anyone but the admin', async () => {
    for (const other of [
      { ...claims, googleSub: '222' },
      { ...claims, email: 'b@x.test' },
      { ...claims, emailVerified: false },
    ]) {
      const { members, requests, refresh } = setup()
      await refresh(other)
      expect(members.get).not.toHaveBeenCalled()
      expect(requests.transact).not.toHaveBeenCalled()
    }
  })

  it('writes nothing and logs one line when the address is in use', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    for (const addr of [{ memberSub: '999' }, { liveInvite: 'inv' }, { memoryUntil: 5 }]) {
      warn.mockClear()
      const { requests, refresh } = setup({ addr })
      await refresh(claims)
      expect(requests.transact).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(warn.mock.calls)).not.toContain('x.test')
    }
    warn.mockRestore()
  })

  it('passes on any other transaction failure', async () => {
    const markFailed = cancelled('None', 'ConditionalCheckFailed')
    await expect(setup({ transact: markFailed }).refresh(claims)).rejects.toBe(markFailed)
    const other = new Error('boom')
    await expect(setup({ transact: other }).refresh(claims)).rejects.toBe(other)
  })
})
