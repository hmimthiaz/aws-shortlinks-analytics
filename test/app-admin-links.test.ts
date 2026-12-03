import { describe, expect, it } from 'vitest'
import { ownerOf } from '../app/src/admin-links-view.js'

describe('ownerOf', () => {
  it('omits the owner without an ownerId', () => {
    expect(ownerOf({})).toBeUndefined()
  })
  it('prefers the profile name, then the email', () => {
    expect(ownerOf({ ownerId: 'a1', owner: { email: 'a@b.c', name: 'Ann' } })?.label).toBe('Ann')
    expect(ownerOf({ ownerId: 'a1', owner: { email: 'a@b.c' } })?.label).toBe('a@b.c')
  })
  it('shortens the ID when the profile is gone', () => {
    expect(ownerOf({ ownerId: '112233449001' })).toEqual({
      label: '1122…9001',
      href: '#/admin/members/112233449001',
    })
  })
})
