import { describe, expect, it } from 'vitest'
import { parseRoute } from '../app/src/route.js'

describe('parseRoute', () => {
  it('parses the known routes', () => {
    expect(parseRoute('#/blocklist')).toEqual({ name: 'blocklist' })
    expect(parseRoute('#/new')).toEqual({ name: 'new' })
    expect(parseRoute('#/links/abc')).toEqual({ name: 'edit', code: 'abc' })
    expect(parseRoute('#/links/abc/stats')).toEqual({ name: 'stats', code: 'abc' })
  })

  it('falls back to the list', () => {
    expect(parseRoute('#/blocklist/x')).toEqual({ name: 'list' })
  })
})
