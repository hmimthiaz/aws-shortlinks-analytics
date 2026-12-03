import { describe, expect, it } from 'vitest'
import { parseEntry } from '../src/check/blocklist-entry.js'

const D = 'example.com'
const domain = (value: string, extra: object = {}, d = D) =>
  parseEntry({ kind: 'domain', value, ...extra }, d)
const address = (value: string) => parseEntry({ kind: 'address', value }, D)
const DOMAIN_MSG = 'Enter a host name such as example.com.'
const ADDRESS_MSG = 'Enter an http(s) address such as https://example.com/page.'

describe('domain entries', () => {
  it.each([
    ['Evil.COM.', 'evil.com'],
    ['bücher.de', 'xn--bcher-kva.de'],
    ['www.evil.com', 'www.evil.com'],
    ['foo.github.io', 'foo.github.io'],
    ['1.2.3.4', '1.2.3.4'],
  ])('accepts %s', (input, value) => {
    expect(domain(input)).toEqual({ ok: true, kind: 'domain', value, privateSuffix: false })
  })

  it.each(['', 'evil', 'https://evil.com/', 'evil.com/x', 'exa mple.com'])(
    'rejects %j',
    (input) => {
      expect(domain(input)).toEqual({ ok: false, error: 'invalid_entry', message: DOMAIN_MSG })
    },
  )

  it.each(['com', 'co.uk', 'AE'])('refuses public suffix %s', (input) => {
    const r = domain(input)
    expect(r).toMatchObject({ ok: false, error: 'public_suffix' })
  })

  it('words the public suffix message', () => {
    expect(domain('com')).toMatchObject({
      message: 'com is a public suffix and cannot be blocked.',
    })
  })

  it.each(['example.com', 'app.example.com'])('refuses own domain %s', (input) => {
    expect(domain(input)).toEqual({
      ok: false,
      error: 'own_domain',
      message: 'example.com and its subdomains cannot be blocked.',
    })
  })

  it('refuses a parent of the site domain', () => {
    expect(domain('example.com', {}, 'links.example.com')).toEqual({
      ok: false,
      error: 'own_domain',
      message: 'links.example.com and its subdomains cannot be blocked.',
    })
  })

  it('needs confirmation for a private suffix', () => {
    expect(domain('github.io')).toEqual({
      ok: false,
      error: 'confirm_private_suffix',
      message:
        'github.io is a shared platform suffix: every site under it would be blocked. Confirm to add it.',
    })
    expect(domain('github.io', { confirmPrivateSuffix: true })).toEqual({
      ok: true,
      kind: 'domain',
      value: 'github.io',
      privateSuffix: true,
    })
  })
})

describe('address entries', () => {
  it.each([
    ['https://www.Evil.com/abc123/?q=1#x', 'evil.com/abc123'],
    ['evil.com/a//b', 'evil.com/a/b'],
    ['http://evil.com', 'evil.com'],
    ['https://github.io/x', 'github.io/x'],
    ['https://1.2.3.4/x', '1.2.3.4/x'],
  ])('accepts %s', (input, value) => {
    expect(address(input)).toEqual({ ok: true, kind: 'address', value, privateSuffix: false })
  })

  it.each([
    'ftp://evil.com/x',
    'FTP://evil.com/x',
    'evil/x',
    'https://intranet/x',
    'https://exa mple.com/',
  ])('rejects %j', (input) => {
    expect(address(input)).toEqual({ ok: false, error: 'invalid_entry', message: ADDRESS_MSG })
  })

  it('refuses the own domain', () => {
    expect(address('https://app.example.com/x')).toMatchObject({ ok: false, error: 'own_domain' })
  })

  it('refuses a public suffix', () => {
    expect(address('https://co.uk/x')).toMatchObject({ ok: false, error: 'public_suffix' })
  })
})
