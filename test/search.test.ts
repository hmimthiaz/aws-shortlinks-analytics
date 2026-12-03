import { describe, expect, it } from 'vitest'
import { nameSearchOf, searchText } from '../src/shared/search.js'

describe('searchText', () => {
  it('trims, lowercases, drops empty parts and joins with a space', () => {
    expect(searchText(' Abc ', undefined, '', 'HTTPS://X.Test/Path')).toBe(
      'abc https://x.test/path',
    )
  })

  it('is empty with no parts', () => {
    expect(searchText()).toBe('')
  })
})

describe('nameSearchOf', () => {
  it('trims and lowercases the name', () => {
    expect(nameSearchOf('  Ann LEE ')).toBe('ann lee')
  })

  it('is undefined for a blank or missing name', () => {
    expect(nameSearchOf('  ')).toBeUndefined()
    expect(nameSearchOf(undefined)).toBeUndefined()
  })
})
