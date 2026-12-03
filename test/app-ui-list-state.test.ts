import { describe, expect, it } from 'vitest'
import { apiPath, listHash, parseListHash } from '../app/src/ui/list-state.js'

describe('parseListHash', () => {
  it('splits the path and the query', () => {
    expect(parseListHash('#/admin/members?q=sara&via=invite')).toEqual({
      path: '/admin/members',
      params: { q: 'sara', via: 'invite' },
    })
  })

  it('returns no params without a query', () => {
    expect(parseListHash('#/links')).toEqual({ path: '/links', params: {} })
    expect(parseListHash('')).toEqual({ path: '', params: {} })
  })

  it('drops empty values', () => {
    expect(parseListHash('#/links?q=&via=invite').params).toEqual({ via: 'invite' })
  })
})

describe('listHash', () => {
  it('round trips through parseListHash', () => {
    const state = { path: '/admin/members', params: { q: 'sara', via: 'invite' } }
    expect(parseListHash(listHash(state))).toEqual(state)
  })

  it('drops empty values and sorts keys', () => {
    expect(listHash({ path: '/links', params: { via: 'invite', q: '', a: 'b' } })).toBe(
      '#/links?a=b&via=invite',
    )
    expect(listHash({ path: '/links', params: { q: '' } })).toBe('#/links')
  })

  it('percent-encodes spaces and ampersands in q', () => {
    const hash = listHash({ path: '/links', params: { q: 'tom & jerry' } })
    expect(hash).toBe('#/links?q=tom%20%26%20jerry')
    expect(parseListHash(hash).params).toEqual({ q: 'tom & jerry' })
  })
})

describe('apiPath', () => {
  it('returns the endpoint alone when nothing to add', () => {
    expect(apiPath('/api/links', {})).toBe('/api/links')
    expect(apiPath('/api/links', { q: '' }, '')).toBe('/api/links')
  })

  it('omits empty params and sorts the rest', () => {
    expect(apiPath('/api/links', { via: 'invite', q: '', a: 'x y' })).toBe(
      '/api/links?a=x%20y&via=invite',
    )
  })

  it('adds the cursor last', () => {
    expect(apiPath('/api/links', { z: '1', a: '2' }, 'c/d=')).toBe(
      '/api/links?a=2&z=1&cursor=c%2Fd%3D',
    )
    expect(apiPath('/api/links', {}, 'abc')).toBe('/api/links?cursor=abc')
  })
})
