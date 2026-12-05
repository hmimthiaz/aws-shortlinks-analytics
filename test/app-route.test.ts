import { describe, expect, it } from 'vitest'
import { parseRoute } from '../app/src/route.js'

describe('parseRoute', () => {
  it('parses the known routes', () => {
    expect(parseRoute('#/blocklist')).toEqual({ name: 'blocklist', tab: 'active' })
    expect(parseRoute('#/new')).toEqual({ name: 'new' })
    expect(parseRoute('#/links/abc')).toEqual({ name: 'edit', code: 'abc' })
    expect(parseRoute('#/links/abc/stats')).toEqual({ name: 'stats', code: 'abc' })
  })

  it('parses the new list routes and ignores list state', () => {
    expect(parseRoute('#/deleted')).toEqual({ name: 'deleted' })
    expect(parseRoute('#/blocklist/drafts')).toEqual({ name: 'blocklist', tab: 'drafts' })
    expect(parseRoute('#/blocklist/removed')).toEqual({ name: 'blocklist', tab: 'removed' })
    expect(parseRoute('#/admin/members/123/invites')).toEqual({
      name: 'adminMember',
      sub: '123',
      tab: 'invites',
    })
    expect(parseRoute('#/admin/members/123?x=1')).toEqual({
      name: 'adminMember',
      sub: '123',
      tab: 'links',
    })
    expect(parseRoute('#/admin/members?q=a&via=invite')).toEqual({
      name: 'adminMembers',
      status: 'active',
    })
    expect(parseRoute('#/links/abc?x=1')).toEqual({ name: 'edit', code: 'abc' })
  })

  it('parses the admin member apps route', () => {
    expect(parseRoute('#/admin/members/42/apps')).toEqual({
      name: 'adminMember',
      sub: '42',
      tab: 'apps',
    })
    expect(parseRoute('#/admin/members/42/apps/x')).toEqual({ name: 'list' })
  })

  it('parses the admin messages route', () => {
    expect(parseRoute('#/admin/messages')).toEqual({ name: 'adminMessages' })
  })

  it('falls back to the list', () => {
    expect(parseRoute('#/blocklist/x')).toEqual({ name: 'list' })
    expect(parseRoute('#/blocklist/other')).toEqual({ name: 'list' })
  })
})
