import { customAlphabet } from 'nanoid'
import { isValidCode, normalizeCode } from './link-code-rules.js'

export {
  CODE_PATTERN,
  isValidCode,
  isValidCustomCode,
  MAX_CODE_LENGTH,
  MIN_CODE_LENGTH,
  normalizeCode,
  RESERVED_CODES,
} from './link-code-rules.js'

export const CODE_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'
const GENERATED_CODE_LENGTH = 7

export const generateCode: () => string = customAlphabet(CODE_ALPHABET, GENERATED_CODE_LENGTH)

export function codeFromPath(rawPath: string): string | null {
  if (!rawPath.startsWith('/')) return null
  const code = normalizeCode(rawPath.slice(1))
  return isValidCode(code) ? code : null
}
