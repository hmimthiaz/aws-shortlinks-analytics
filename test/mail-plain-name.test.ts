import { describe, expect, it } from 'vitest'
import { plainName } from '../src/mail/plain-name.js'

describe('plainName', () => {
  it.each(['Omar Hassan', "Zoë O'Brien-Smith", 'محمد علي', 'J. R. Tolkien'])('keeps %s', (name) => {
    expect(plainName(name)).toBe(name)
  })

  it.each([
    undefined,
    '',
    'omar@gmail.com',
    'Win at evil.com/x',
    'Win at evil.com',
    'Visit evil.com',
    'http://a',
    'Agent 007',
    'a'.repeat(61),
    '<b>x</b>',
  ])('rejects %s', (name) => {
    expect(plainName(name)).toBeUndefined()
  })

  it('cleans the name before checking it', () => {
    expect(plainName('  Omar ​  Hassan ')).toBe('Omar Hassan')
  })
})
