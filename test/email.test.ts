import { describe, expect, it } from 'vitest'
import { emailDomain, normaliseEmail } from '../src/shared/email.js'

describe('normaliseEmail', () => {
  it('folds gmail dots, plus tags and case', () => {
    expect(normaliseEmail(' John.Smith+news@GMAIL.com ')).toBe('johnsmith@gmail.com')
  })

  it('maps googlemail to gmail', () => {
    expect(normaliseEmail('j.o.h.n@googlemail.com')).toBe('john@gmail.com')
  })

  it('only lowercases other domains', () => {
    expect(normaliseEmail('Jane+x@Example.COM')).toBe('jane+x@example.com')
    expect(normaliseEmail('a.b@company.ae')).toBe('a.b@company.ae')
  })

  it.each(['+x@gmail.com', 'nobody', 'x@'])('rejects %s', (email) => {
    expect(() => normaliseEmail(email)).toThrow('Invalid email')
  })
})

describe('emailDomain', () => {
  it('returns the part after the last @', () => {
    expect(emailDomain('jane@example.com')).toBe('example.com')
    expect(emailDomain('a@b@c.org')).toBe('c.org')
  })
})
