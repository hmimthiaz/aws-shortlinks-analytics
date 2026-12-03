import { describe, expect, it } from 'vitest'
import { navActive } from '../app/src/shell.js'

describe('navActive', () => {
  it('marks My links for the list, deleted and link pages', () => {
    expect(navActive('', '#/')).toBe(true)
    expect(navActive('#/deleted', '#/')).toBe(true)
    expect(navActive('#/links/abc', '#/')).toBe(true)
  })

  it('marks a section for its sub-pages, ignoring the query', () => {
    expect(navActive('#/admin/members/1/invites', '#/admin/members')).toBe(true)
    expect(navActive('#/blocklist/drafts?q=x', '#/blocklist')).toBe(true)
  })

  it('does not mark My links for other pages', () => {
    expect(navActive('#/invites', '#/')).toBe(false)
  })
})
