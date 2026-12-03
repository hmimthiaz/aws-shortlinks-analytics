import { describe, expect, it } from 'vitest'
import { decodeIndexCursor, encodeIndexCursor } from '../functions/app/index-cursor.js'

const key = { pk: 'MEMBER#1', sk: 'PROFILE', gsi1pk: 'MEMBERS#active', gsi1sk: 'x#1' }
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
})
