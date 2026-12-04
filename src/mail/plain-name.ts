import { cleanName } from '../shared/profile.js'

const PLAIN_NAME = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u
// A dot straight before a letter looks like a domain (evil.com); "J. R." has a space after it.
const DOMAIN_LIKE = /\.\p{L}/u
const MAX_CHARS = 60

/** A display name that is safe to print in an email: letters, marks, spaces and . ' - only, and no domain-like part. */
export function plainName(name: string | undefined): string | undefined {
  const cleaned = cleanName(name)
  if (cleaned === undefined) return undefined
  if (
    Array.from(cleaned).length > MAX_CHARS ||
    !PLAIN_NAME.test(cleaned) ||
    DOMAIN_LIKE.test(cleaned)
  )
    return undefined
  return cleaned
}
