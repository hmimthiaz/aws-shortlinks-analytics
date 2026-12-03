import { describe, expect, it } from 'vitest'
import { cleanName, cleanPicture } from '../src/shared/profile.js'

describe('cleanName', () => {
  it('drops control and direction characters and squeezes spaces', () => {
    expect(cleanName('Ann\u0000‮  Lee ')).toBe('Ann Lee')
    expect(cleanName('Ann\nLee')).toBe('Ann Lee')
  })

  it('keeps zero-width joiners that some scripts need', () => {
    expect(cleanName('می‌خواهم')).toBe('می‌خواهم')
    expect(cleanName('a‍b')).toBe('a‍b')
  })

  it('caps the name at 100 characters, counting by code point', () => {
    expect(cleanName('a'.repeat(500))).toBe('a'.repeat(100))
    expect(cleanName('😀'.repeat(150))).toBe('😀'.repeat(100))
  })

  it('treats blank or non-text values as no name', () => {
    expect(cleanName('   ')).toBeUndefined()
    expect(cleanName('‮')).toBeUndefined()
    expect(cleanName(42)).toBeUndefined()
    expect(cleanName(undefined)).toBeUndefined()
  })
})

describe('cleanPicture', () => {
  it('accepts an https picture on a googleusercontent.com subdomain', () => {
    const url = 'https://lh3.googleusercontent.com/a/ACg8ocK=s96-c'
    expect(cleanPicture(url)).toBe(url)
  })

  it.each([
    ['plain http', 'http://lh3.googleusercontent.com/a/x'],
    ['the bare domain, which the CSP does not allow', 'https://googleusercontent.com/x'],
    ['another host with the name in the path', 'https://evil.example/googleusercontent.com'],
    ['a look-alike host', 'https://googleusercontent.com.evil.example/x'],
    ['a look-alike suffix', 'https://lh3.notgoogleusercontent.com/x'],
    ['credentials in the address', 'https://u:p@lh3.googleusercontent.com/x'],
    ['an explicit port', 'https://lh3.googleusercontent.com:8443/x'],
    ['not a URL', 'lh3.googleusercontent.com/x'],
    ['too long', `https://lh3.googleusercontent.com/${'a'.repeat(2048)}`],
    ['not text', 7],
  ])('rejects %s', (_label, value) => {
    expect(cleanPicture(value)).toBeUndefined()
  })
})
