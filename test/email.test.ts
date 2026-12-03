import { describe, expect, it } from 'vitest'
import { emailDomain, normaliseEmail } from '../src/shared/email.js'

describe('normaliseEmail', () => {
  it('folds gmail dots, plus tags and case', () => {
    expect(normaliseEmail(' Test.User+news@GMAIL.com ')).toBe('testuser@gmail.com')
  })

  it('maps googlemail to gmail', () => {
    expect(normaliseEmail('t.e.s.t@googlemail.com')).toBe('test@gmail.com')
  })

  it('only lowercases other domains', () => {
    expect(normaliseEmail('Test.Member+x@Example.COM')).toBe('test.member+x@example.com')
    expect(normaliseEmail('a.b@example.org')).toBe('a.b@example.org')
  })

  it.each(['+x@gmail.com', 'nobody', 'x@'])('rejects %s', (email) => {
    expect(() => normaliseEmail(email)).toThrow('Invalid email')
  })
})

describe('emailDomain', () => {
  it('returns the part after the last @', () => {
    expect(emailDomain('test.member@example.com')).toBe('example.com')
    expect(emailDomain('a@b@example.org')).toBe('example.org')
  })
})
