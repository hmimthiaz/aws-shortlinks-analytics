import { describe, expect, it } from 'vitest'
import { TtlCache } from '../functions/redirect/cache.js'

describe('TtlCache', () => {
  it('expires a value after the TTL', () => {
    let time = 0
    const cache = new TtlCache<string>(60_000, 10, () => time)
    cache.set('a', 'x')
    time = 59_999
    expect(cache.get('a')).toEqual({ value: 'x', remainingMs: 1 })
    time = 60_000
    expect(cache.get('a')).toBeUndefined()
  })

  it('clears all entries when full', () => {
    const cache = new TtlCache<string>(60_000, 2, () => 0)
    cache.set('a', '1')
    cache.set('b', '2')
    cache.set('c', '3')
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('c')?.value).toBe('3')
  })
})
