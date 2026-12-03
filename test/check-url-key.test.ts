import { describe, expect, it } from 'vitest'
import {
  chainEntry,
  chainKey,
  hostKey,
  linkUrlKeys,
  matchesAddress,
  matchesDomain,
  urlKey,
  type UrlKey,
} from '../src/check/url-key.js'

function key(url: string): UrlKey {
  const k = urlKey(url)
  if (!k) throw new Error(`no key for ${url}`)
  return k
}

describe('hostKey', () => {
  it.each([
    ['Example.COM', 'example.com'],
    ['Bücher.DE.', 'xn--bcher-kva.de'],
    ['xn--bcher-kva.de', 'xn--bcher-kva.de'],
    ['0x7f.1', '127.0.0.1'],
    ['8.8.8.8', '8.8.8.8'],
    ['[::FFFF:7F00:1]', '::ffff:7f00:1'],
    ['0:0:0:0:0:0:0:1', '::1'],
    ['a_b.example.com', 'a_b.example.com'],
  ])('%s -> %s', (input, expected) => {
    expect(hostKey(input)).toBe(expected)
  })

  it.each([[''], ['exa mple.com'], ['a..b'], ['[zz]'], ['a'.repeat(64) + '.com']])(
    'rejects %s',
    (input) => {
      expect(hostKey(input)).toBeUndefined()
    },
  )
})

describe('urlKey', () => {
  it.each<[string, UrlKey]>([
    [
      'https://www.Example.com:8443/a//b/%7euser/%41?x=1#f',
      { host: 'www.example.com', bareHost: 'example.com', path: '/a/b/~user/A' },
    ],
    ['http://[0:0:0:0:0:0:0:1]:80/', { host: '::1', bareHost: '::1', path: '' }],
    ['https://example.com./x/', { host: 'example.com', bareHost: 'example.com', path: '/x' }],
    [
      'https://bücher.de/Ä',
      { host: 'xn--bcher-kva.de', bareHost: 'xn--bcher-kva.de', path: '/%C3%84' },
    ],
    ['https://example.com/a%2fb', { host: 'example.com', bareHost: 'example.com', path: '/a%2Fb' }],
    ['https://example.com', { host: 'example.com', bareHost: 'example.com', path: '' }],
  ])('%s', (input, expected) => {
    expect(urlKey(input)).toEqual(expected)
  })

  it.each([['ftp://example.com/'], ['not a url'], ['javascript:alert(1)']])(
    'rejects %s',
    (input) => {
      expect(urlKey(input)).toBeUndefined()
    },
  )
})

describe('chainEntry', () => {
  it.each([
    ['https://WWW.Example.com.:443/a/b?q=1#f', 'www.example.com/a/b'],
    ['http://[::1]:8080/x', '[::1]/x'],
    ['https://example.com', 'example.com/'],
    ['mailto:a@b.c', undefined],
  ])('%s -> %s', (input, expected) => {
    expect(chainEntry(input)).toBe(expected)
  })
})

describe('chainKey', () => {
  it('re-parses an IPv6 entry', () => {
    expect(chainKey('[::1]/x')).toEqual({ host: '::1', bareHost: '::1', path: '/x' })
  })

  it('round-trips through chainEntry', () => {
    const u = 'https://www.example.com/a/b/?q=1'
    expect(chainKey(chainEntry(u) ?? '')).toEqual(urlKey(u))
  })
})

describe('linkUrlKeys', () => {
  it('keys the destination and every redirect hop, skipping invalid ones', () => {
    expect(linkUrlKeys('https://www.a.test/x/', ['b.test/y', 'not a host/'])).toEqual([
      { host: 'www.a.test', bareHost: 'a.test', path: '/x' },
      { host: 'b.test', bareHost: 'b.test', path: '/y' },
    ])
  })

  it('handles a link without a destination or chain', () => {
    expect(linkUrlKeys(undefined)).toEqual([])
  })
})

describe('matchesDomain', () => {
  it.each([
    ['example.com', 'https://a.b.example.com/', true],
    ['example.com', 'https://example.com/', true],
    ['example.com', 'https://www.example.com/', true],
    ['1.2.3.4', 'http://1.2.3.4/x', true],
    ['::1', 'http://[::1]/', true],
    ['example.com', 'https://badexample.com/', false],
    ['example.com', 'https://example.com.evil.net/', false],
    ['b.example.com', 'https://example.com/', false],
    ['www.example.com', 'https://example.com/', false],
    ['1.2.3.4', 'http://11.2.3.4/', false],
  ])('%s vs %s -> %s', (value, url, expected) => {
    expect(matchesDomain(value, key(url))).toBe(expected)
  })
})

describe('matchesAddress', () => {
  it.each([
    ['example.com/abc123', 'https://www.example.com/abc123?x=1', true],
    ['example.com/abc123', 'http://example.com/abc123/', true],
    ['example.com/abc123', 'https://example.com/abc123/more', true],
    ['example.com/abc123', 'https://example.com//abc123', true],
    ['example.com/abc123', 'https://example.com/%61bc123', true],
    ['example.com/abc123', 'https://example.com:8443/abc123#f', true],
    ['example.com/abc123', 'https://example.com/abc1234', false],
    ['example.com/abc123', 'https://example.com/ABC123', false],
    ['example.com/abc123', 'https://sub.example.com/abc123', false],
    ['example.com/abc123', 'https://example.com/', false],
    ['example.com/abc123', 'https://example.org/abc123', false],
    ['example.com', 'https://example.com/any/page', true],
    ['example.com', 'https://www.example.com/', true],
    ['example.com', 'https://a.example.com/', false],
  ])('%s vs %s -> %s', (value, url, expected) => {
    expect(matchesAddress(value, key(url))).toBe(expected)
  })
})
