import { describe, expect, it } from 'vitest'
import { parsePutLinkArgs } from '../scripts/put-link.js'

describe('parsePutLinkArgs', () => {
  it('normalizes the code and keeps the URL', () => {
    expect(parsePutLinkArgs(['Hello', 'https://example.org/x'])).toEqual({
      code: 'hello',
      destination: 'https://example.org/x',
    })
  })

  it('normalizes the destination', () => {
    expect(parsePutLinkArgs(['hello', 'https://Example.org']).destination).toBe(
      'https://example.org/',
    )
  })

  it('rejects reserved and malformed codes', () => {
    expect(() => parsePutLinkArgs(['admin', 'https://example.org'])).toThrow('Invalid code')
    expect(() => parsePutLinkArgs(['a.b', 'https://example.org'])).toThrow('Invalid code')
    expect(() => parsePutLinkArgs(['ab', 'https://example.org'])).toThrow('Invalid code')
  })

  it('rejects non-http(s) destinations', () => {
    expect(() => parsePutLinkArgs(['hello', 'ftp://example.org'])).toThrow('http(s) URL')
    expect(() => parsePutLinkArgs(['hello', 'not a url'])).toThrow('http(s) URL')
  })

  it('requires exactly two arguments', () => {
    expect(() => parsePutLinkArgs(['hello'])).toThrow('Usage:')
  })
})
