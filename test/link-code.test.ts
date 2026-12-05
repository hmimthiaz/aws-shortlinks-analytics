import { describe, expect, it } from 'vitest'
import {
  CODE_ALPHABET,
  codeFromPath,
  generateCode,
  isValidCode,
  isValidCustomCode,
} from '../src/shared/link-code.js'

describe('link-code', () => {
  it('has a 31-character alphabet without ambiguous characters', () => {
    expect(CODE_ALPHABET.length).toBe(31)
    for (const ch of ['0', 'o', '1', 'l', 'i', '-', '_']) {
      expect(CODE_ALPHABET).not.toContain(ch)
    }
  })

  it('generates 7-character codes from the alphabet', () => {
    for (let i = 0; i < 1000; i++) {
      expect(generateCode()).toMatch(/^[2-9a-hjkmnp-z]{7}$/)
    }
  })

  it('normalizes valid paths', () => {
    expect(codeFromPath('/K7HQ3MP')).toBe('k7hq3mp')
    expect(codeFromPath('/my_link-2')).toBe('my_link-2')
    expect(codeFromPath('/' + 'a'.repeat(50))).toBe('a'.repeat(50))
  })

  it.each([
    '',
    '/',
    'abc',
    '/ab',
    '/' + 'a'.repeat(51),
    '/a.b',
    '/abc/',
    '/-abc',
    '/abc_',
    '/a--b',
    '/a-_b',
    '/%41bc',
    '/abc?x=1',
  ])('rejects path %j', (path) => {
    expect(codeFromPath(path)).toBeNull()
  })

  it('rejects reserved custom codes', () => {
    expect(isValidCustomCode('admin')).toBe(false)
    expect(isValidCustomCode('report')).toBe(false)
    expect(isValidCustomCode('site')).toBe(false)
    expect(isValidCustomCode('my-link')).toBe(true)
  })

  it('reserves mcp as a custom code but keeps it a valid code for existing links', () => {
    expect(isValidCustomCode('mcp')).toBe(false)
    expect(isValidCode('mcp')).toBe(true)
    expect(codeFromPath('/mcp')).toBe('mcp')
  })
})
