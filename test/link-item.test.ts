import { describe, expect, it } from 'vitest'
import { linkKey } from '../src/shared/link-item.js'

describe('linkKey', () => {
  it('builds the single-table key', () => {
    expect(linkKey('abc')).toEqual({ pk: 'LINK#abc', sk: 'LINK' })
  })
})
