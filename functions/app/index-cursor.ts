import { z } from 'zod'
import type { IndexKey, ItemKey } from '../../src/shared/table-keys.js'

export type IndexPageKey = ItemKey & IndexKey
export type AllLinksPageKey = ItemKey & { gsi2pk: string; gsi2sk: string }

const MAX_CURSOR_TEXT = 2500

const field = z.string().min(1).max(300)
const indexSchema = z.strictObject({ pk: field, sk: field, gsi1pk: field, gsi1sk: field })
const allLinksSchema = z.strictObject({ pk: field, sk: field, gsi2pk: field, gsi2sk: field })

function decodeWith<T>(schema: z.ZodType<T>, text: string): T | undefined {
  if (text.length > MAX_CURSOR_TEXT || !/^[A-Za-z0-9_-]+$/.test(text)) return undefined
  let json: unknown
  try {
    json = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
  const parsed = schema.safeParse(json)
  return parsed.success ? parsed.data : undefined
}

export function encodeIndexCursor(key: IndexPageKey): string {
  const { pk, sk, gsi1pk, gsi1sk } = key
  return Buffer.from(JSON.stringify({ pk, sk, gsi1pk, gsi1sk })).toString('base64url')
}

export function decodeIndexCursor(text: string): IndexPageKey | undefined {
  return decodeWith(indexSchema, text)
}

export function encodeAllLinksCursor(key: AllLinksPageKey): string {
  const { pk, sk, gsi2pk, gsi2sk } = key
  return Buffer.from(JSON.stringify({ pk, sk, gsi2pk, gsi2sk })).toString('base64url')
}

export function decodeAllLinksCursor(text: string): AllLinksPageKey | undefined {
  return decodeWith(allLinksSchema, text)
}
