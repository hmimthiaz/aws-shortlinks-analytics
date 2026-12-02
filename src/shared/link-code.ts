import { customAlphabet } from 'nanoid'

export const CODE_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'
export const GENERATED_CODE_LENGTH = 7
export const MIN_CODE_LENGTH = 3
export const MAX_CODE_LENGTH = 50

export const RESERVED_CODES: ReadonlySet<string> = new Set([
  'about',
  'account',
  'admin',
  'api',
  'app',
  'assets',
  'auth',
  'contact',
  'dashboard',
  'health',
  'help',
  'login',
  'logout',
  'privacy',
  'report',
  'robots',
  'settings',
  'signin',
  'signup',
  'site',
  'sitemap',
  'static',
  'status',
  'terms',
  'www',
])

export const CODE_PATTERN = /^[a-z0-9]+([-_][a-z0-9]+)*$/

export const generateCode: () => string = customAlphabet(CODE_ALPHABET, GENERATED_CODE_LENGTH)

export function normalizeCode(input: string): string {
  return input.toLowerCase()
}

export function isValidCode(code: string): boolean {
  return code.length >= MIN_CODE_LENGTH && code.length <= MAX_CODE_LENGTH && CODE_PATTERN.test(code)
}

export function isValidCustomCode(code: string): boolean {
  return isValidCode(code) && !RESERVED_CODES.has(code)
}

export function codeFromPath(rawPath: string): string | null {
  if (!rawPath.startsWith('/')) return null
  const code = normalizeCode(rawPath.slice(1))
  return isValidCode(code) ? code : null
}
