import { describe, expect, it } from 'vitest'
import {
  decodeAllLinksCursor,
  decodeIndexCursor,
  encodeAllLinksCursor,
  encodeIndexCursor,
} from '../functions/app/index-cursor.js'

const key = { pk: 'MEMBER#1', sk: 'PROFILE', gsi1pk: 'MEMBERS#active', gsi1sk: 'x#1' }
const allLinksKey = {
  pk: 'LINK#abc',
  sk: 'LINK',
  gsi2pk: 'LINK',
  gsi2sk: '2026-12-03T10:00:00.000Z#abc',
}
const b64 = (value: string) => Buffer.from(value).toString('base64url')

describe('index cursor', () => {
  it('round-trips a gsi1 page key', () => {
    expect(decodeIndexCursor(encodeIndexCursor(key))).toEqual(key)
  })

  it('rejects malformed cursors', () => {
    const short: Record<string, string> = { ...key }
    delete short.gsi1sk
    for (const text of [
      '',
      '!!',
      'a'.repeat(2501),
      b64('{'),
      b64(JSON.stringify(short)),
      b64(JSON.stringify({ ...key, x: 1 })),
    ]) {
      expect(decodeIndexCursor(text)).toBeUndefined()
    }
  })

  it('round-trips a gsi2 all-links page key and drops extra fields when encoding', () => {
    const withExtra = { ...allLinksKey, gsi1pk: 'x', gsi1sk: 'y' }
    expect(decodeAllLinksCursor(encodeAllLinksCursor(withExtra))).toEqual(allLinksKey)
  })

  it('keeps gsi1 and gsi2 cursors from decoding as each other', () => {
    expect(decodeAllLinksCursor(encodeIndexCursor(key))).toBeUndefined()
    expect(decodeIndexCursor(encodeAllLinksCursor(allLinksKey))).toBeUndefined()
  })

  it('rejects malformed all-links cursors', () => {
    const short: Record<string, string> = { ...allLinksKey }
    delete short.gsi2sk
    for (const text of [
      '',
      'abc+def',
      'a'.repeat(2501),
      b64('{'),
      b64(JSON.stringify(short)),
      b64(JSON.stringify({ ...allLinksKey, x: 1 })),
      b64(JSON.stringify({ ...allLinksKey, gsi2sk: 'a'.repeat(301) })),
    ]) {
      expect(decodeAllLinksCursor(text)).toBeUndefined()
    }
  })
})
