import { describe, expect, it } from 'vitest'
import { MAX_DESTINATION_LENGTH } from '../src/shared/destination.js'
import { parsePutLinkArgs } from '../scripts/put-link.js'

const DOMAIN = 'example.com'

describe('parsePutLinkArgs', () => {
  it('normalizes the code and keeps the URL', () => {
    expect(parsePutLinkArgs(['Hello', 'https://example.org/x'], DOMAIN)).toEqual({
      code: 'hello',
      destination: 'https://example.org/x',
    })
  })

  it('normalizes the destination', () => {
    expect(parsePutLinkArgs(['hello', 'https://Example.org'], DOMAIN).destination).toBe(
      'https://example.org/',
    )
  })

  it('rejects reserved and malformed codes', () => {
    expect(() => parsePutLinkArgs(['admin', 'https://example.org'], DOMAIN)).toThrow('Invalid code')
    expect(() => parsePutLinkArgs(['a.b', 'https://example.org'], DOMAIN)).toThrow('Invalid code')
    expect(() => parsePutLinkArgs(['ab', 'https://example.org'], DOMAIN)).toThrow('Invalid code')
  })

  it('rejects non-http(s) destinations', () => {
    expect(() => parsePutLinkArgs(['hello', 'ftp://example.org'], DOMAIN)).toThrow('http(s) URL')
    expect(() => parsePutLinkArgs(['hello', 'not a url'], DOMAIN)).toThrow('http(s) URL')
  })

  it('rejects destinations with a username or password', () => {
    expect(() => parsePutLinkArgs(['hello', 'https://user@example.org/'], DOMAIN)).toThrow(
      'username or password',
    )
    expect(() => parsePutLinkArgs(['hello', 'https://:pw@example.org/'], DOMAIN)).toThrow(
      'username or password',
    )
  })

  it('caps the destination length', () => {
    const base = 'https://example.org/'
    const fits = base + 'a'.repeat(MAX_DESTINATION_LENGTH - base.length)
    expect(parsePutLinkArgs(['hello', fits], DOMAIN).destination).toBe(fits)
    expect(() => parsePutLinkArgs(['hello', fits + 'a'], DOMAIN)).toThrow('at most 2048')
  })

  it('rejects destinations on the short-link domain and its subdomains', () => {
    expect(() => parsePutLinkArgs(['hello', 'https://Example.com/abc'], DOMAIN)).toThrow(
      'or its subdomains',
    )
    expect(() => parsePutLinkArgs(['hello', 'https://www.example.com/'], DOMAIN)).toThrow(
      'or its subdomains',
    )
    expect(parsePutLinkArgs(['hello', 'https://badexample.com/'], DOMAIN).destination).toBe(
      'https://badexample.com/',
    )
  })

  it('requires exactly two arguments', () => {
    expect(() => parsePutLinkArgs(['hello'], DOMAIN)).toThrow('Usage:')
  })
})
