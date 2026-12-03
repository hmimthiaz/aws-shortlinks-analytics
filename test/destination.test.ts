import { describe, expect, it } from 'vitest'
import { DestinationError, parseDestination } from '../src/shared/destination.js'

const DOMAIN = 'example.com'

describe('parseDestination', () => {
  it('normalizes the href', () => {
    expect(parseDestination('https://Example.org', DOMAIN)).toBe('https://example.org/')
  })

  it('rejects non-http(s) and malformed URLs', () => {
    for (const url of ['ftp://example.org', 'not a url']) {
      expect(() => parseDestination(url, DOMAIN)).toThrow(DestinationError)
      expect(() => parseDestination(url, DOMAIN)).toThrow('Destination must be an http(s) URL.')
    }
  })

  it('rejects a username or password', () => {
    expect(() => parseDestination('https://user@example.org/', DOMAIN)).toThrow(
      'Destination must not contain a username or password.',
    )
  })

  it('caps the href at 2048 characters', () => {
    const base = 'https://example.org/'
    const fits = base + 'a'.repeat(2048 - base.length)
    expect(parseDestination(fits, DOMAIN)).toBe(fits)
    expect(() => parseDestination(fits + 'a', DOMAIN)).toThrow(
      'Destination must be at most 2048 characters.',
    )
  })

  it('rejects the short-link domain and every subdomain', () => {
    for (const url of [
      'https://Example.com/abc',
      'https://www.example.com/',
      'https://app.example.com/x',
      'https://a.b.example.com/',
      'https://example.com./',
    ]) {
      expect(() => parseDestination(url, DOMAIN)).toThrow(
        'Destination must not point at example.com or its subdomains.',
      )
    }
  })

  it('accepts neighbours and look-alikes of the short-link domain', () => {
    expect(parseDestination('https://badexample.com/', DOMAIN)).toBe('https://badexample.com/')
    expect(parseDestination('https://example.com.evil.net/', DOMAIN)).toBe(
      'https://example.com.evil.net/',
    )
    expect(parseDestination('https://example.co/', DOMAIN)).toBe('https://example.co/')
  })
})
