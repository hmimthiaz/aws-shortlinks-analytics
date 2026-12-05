import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  blockedCodesPath,
  loadBlockedCodes,
  writeBlockedCodesFile,
} from '../config/blocked-codes-load.js'
import { readBlockedCodes } from '../src/shared/blocked-codes-file.js'
import { isBlockedCode } from '../src/shared/blocked-codes.js'

function tempFile(content: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'blocked-codes-test-')), 'list.json')
  writeFileSync(path, content)
  return path
}

describe('blockedCodesPath', () => {
  it('defaults to config/blocked-codes.json', () => {
    expect(blockedCodesPath({})).toBe(resolve('config/blocked-codes.json'))
  })

  it('reads SHORTLINKS_BLOCKED_CODES', () => {
    expect(blockedCodesPath({ SHORTLINKS_BLOCKED_CODES: 'test/fixtures/blocked-codes.json' })).toBe(
      resolve('test/fixtures/blocked-codes.json'),
    )
  })
})

describe('loadBlockedCodes', () => {
  it('flattens the example list', () => {
    expect(loadBlockedCodes('config/blocked-codes.example.json').length).toBeGreaterThan(500)
  })

  it('loads the test fixture', () => {
    expect(loadBlockedCodes('test/fixtures/blocked-codes.json')).toEqual(['paypal', '=cbd'])
  })

  it('throws on a missing file', () => {
    expect(() => loadBlockedCodes('/nope/blocked-codes.json')).toThrow(
      /Missing blocked codes file \/nope\/blocked-codes.json: copy config\/blocked-codes.example.json/,
    )
  })

  it('throws on an empty list', () => {
    expect(() => loadBlockedCodes(tempFile('{"groups":{}}'))).toThrow(/empty/)
  })

  it('throws on an invalid entry', () => {
    expect(() => loadBlockedCodes(tempFile('{"groups":{"a":["Bad"]}}'))).toThrow(
      /Invalid blocked code entry "Bad"/,
    )
  })

  it('throws on an extra top-level key', () => {
    expect(() => loadBlockedCodes(tempFile('{"groups":{"a":["x"]},"extra":1}'))).toThrow(
      /Invalid blocked codes file/,
    )
  })

  it('throws on unreadable JSON', () => {
    expect(() => loadBlockedCodes(tempFile('{'))).toThrow(/Cannot read blocked codes file/)
  })
})

describe('writeBlockedCodesFile', () => {
  it('writes the entries to a new file with a safe path', () => {
    const path = writeBlockedCodesFile(['paypal', '=cbd'])
    expect(path).not.toMatch(/[\s'"]/)
    const list = readBlockedCodes(pathToFileURL(path))
    expect(isBlockedCode(list, 'paypal')).toBe(true)
    expect(isBlockedCode(list, 'cbd')).toBe(true)
  })
})

describe('readBlockedCodes', () => {
  it('compiles the shipped list', () => {
    const list = readBlockedCodes(pathToFileURL(tempFile('["=x"]')))
    expect(isBlockedCode(list, 'x')).toBe(true)
    expect(isBlockedCode(list, 'y')).toBe(false)
  })

  it('throws on a missing file', () => {
    expect(() => readBlockedCodes(pathToFileURL('/nope/blocked-codes.json'))).toThrow()
  })

  it('throws on an empty list', () => {
    expect(() => readBlockedCodes(pathToFileURL(tempFile('[]')))).toThrow(/empty/)
  })

  it('throws when the file is not a list of strings', () => {
    expect(() => readBlockedCodes(pathToFileURL(tempFile('{"groups":{}}')))).toThrow(
      /not a list of codes/,
    )
  })
})
