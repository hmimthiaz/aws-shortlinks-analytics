import { z } from 'zod'
import type { IndexKey, ItemKey } from '../../src/shared/table-keys.js'

export type IndexPageKey = ItemKey & IndexKey

const MAX_CURSOR_TEXT = 2500

const field = z.string().min(1).max(300)
const cursorSchema = z.strictObject({ pk: field, sk: field, gsi1pk: field, gsi1sk: field })

export function encodeIndexCursor(key: IndexPageKey): string {
  const { pk, sk, gsi1pk, gsi1sk } = key
  return Buffer.from(JSON.stringify({ pk, sk, gsi1pk, gsi1sk })).toString('base64url')
}

export function decodeIndexCursor(text: string): IndexPageKey | undefined {
  if (text.length > MAX_CURSOR_TEXT || !/^[A-Za-z0-9_-]+$/.test(text)) return undefined
  let json: unknown
  try {
    json = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
  const parsed = cursorSchema.safeParse(json)
  return parsed.success ? parsed.data : undefined
}
