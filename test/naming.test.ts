import { describe, expect, it } from 'vitest'

import { siteNames, siteSlug } from '../lib/naming.js'

describe('siteSlug', () => {
  it('replaces dots with dashes', () => {
    expect(siteSlug('example.com')).toBe('example-com')
    expect(siteSlug('a.b.example.com')).toBe('a-b-example-com')
  })
})

describe('siteNames', () => {
  it('derives every resource name from the domain', () => {
    expect(siteNames('example.com')).toEqual({
      prefix: 'shortlinks-example-com',
      edgeStack: 'shortlinks-example-com-edge',
      appStack: 'shortlinks-example-com-app',
      table: 'shortlinks-example-com-data',
      redirectFunction: 'shortlinks-example-com-redirect',
      referrerFunction: 'shortlinks-example-com-referrer-host',
      siteIndexFunction: 'shortlinks-example-com-site-index',
      webAcl: 'shortlinks-example-com-redirect-acl',
      budget: 'shortlinks-example-com-monthly',
    })
  })

  it('throws when a name would exceed 64 characters', () => {
    expect(() => siteNames('a'.repeat(36) + '.com')).toThrow('too long')
  })

  it('accepts the longest domain that fits', () => {
    expect(() => siteNames('a'.repeat(35) + '.com')).not.toThrow()
  })
})
