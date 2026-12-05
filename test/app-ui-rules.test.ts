import { describe, expect, it } from 'vitest'
import {
  blocklistDomainError,
  blockValueError,
  codeError,
  destinationError,
  emailError,
  extraInvitesError,
  reasonError,
  shortReasonError,
} from '../app/src/ui/rules.js'

describe('destinationError', () => {
  it('explains each failure', () => {
    expect(destinationError('', 'example.com')).toBe('Enter the address people should land on.')
    expect(destinationError('example', 'example.com')).toBe(
      'That isn’t a full web address. Include https://',
    )
    expect(destinationError('ftp://a.com', 'example.com')).toBe(
      'Only http:// and https:// addresses work.',
    )
    expect(destinationError('https://u:p@a.com', 'example.com')).toBe(
      'Remove the username or password from the address.',
    )
    expect(destinationError(`https://a.com/${'x'.repeat(2049)}`, 'example.com')).toBe(
      'Keep it under 2,048 characters.',
    )
    expect(destinationError('https://example.com/x', 'example.com')).toBe(
      'Links can’t point back at example.com.',
    )
    expect(destinationError('https://www.example.com', 'example.com')).toBe(
      'Links can’t point back at example.com.',
    )
  })
  it('accepts a normal address', () => {
    expect(destinationError('https://example.org/a?b=1', 'example.com')).toBe('')
  })
})

describe('codeError', () => {
  it('validates codes', () => {
    expect(codeError('')).toBe('')
    expect(codeError('ab')).toBe('Use 3–50 characters.')
    expect(codeError('a--b')).toBe('Letters and digits, with single - or _ between them.')
    expect(codeError('admin')).toBe('')
    expect(codeError('My-Name')).toBe('')
    for (const bad of ['café', '🔥fire', 'Kíll', '\u212Aill'])
      expect(codeError(bad)).toBe('Letters and digits, with single - or _ between them.')
    expect(codeError('a'.repeat(51))).toBe('Use 3–50 characters.')
    expect(codeError('my-link_1')).toBe('')
  })
})

describe('other fields', () => {
  it('validates email', () => {
    expect(emailError('')).toBe('Enter an email address.')
    expect(emailError('nope')).toBe('That doesn’t look like an email address.')
    expect(emailError('a@b.co')).toBe('')
  })
  it('validates reasons', () => {
    expect(reasonError('123456789', 500)).toBe('Write at least 10 characters.')
    expect(reasonError('1234567890', 500)).toBe('')
    expect(reasonError('x'.repeat(501), 500)).toBe('Keep it under 500 characters.')
  })
  it('validates block values', () => {
    expect(blockValueError('sub', '12a')).toBe('A Google ID is digits only.')
    expect(blockValueError('sub', '123')).toBe('')
    expect(blockValueError('email', 'x')).toBe('That doesn’t look like an email address.')
  })
  it('validates extra invites', () => {
    expect(extraInvitesError('101')).toBe('Use a whole number from 0 to 100.')
    expect(extraInvitesError('7')).toBe('')
  })
  it('validates blocklist domains', () => {
    expect(blocklistDomainError('')).toBe('Enter a domain.')
    expect(blocklistDomainError('https://x.com')).toBe(
      'Enter just the domain, without https:// or a path.',
    )
    expect(blocklistDomainError('x')).toBe('That doesn’t look like a domain.')
    expect(blocklistDomainError('bad.example.com')).toBe('')
  })
  it('validates short reasons', () => {
    expect(shortReasonError('', true)).toBe('Say why this is blocked.')
    expect(shortReasonError('', false)).toBe('')
    expect(shortReasonError('x'.repeat(501), false)).toBe('Keep it under 500 characters.')
  })
})
