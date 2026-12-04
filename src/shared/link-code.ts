import { customAlphabet } from 'nanoid'

export {
  CODE_PATTERN,
  codeFromPath,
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
