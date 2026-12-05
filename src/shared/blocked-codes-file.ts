import { readFileSync } from 'node:fs'
import { compileBlockedCodes, type BlockedList } from './blocked-codes.js'

export function readBlockedCodes(url: URL): BlockedList {
  const entries: unknown = JSON.parse(readFileSync(url, 'utf8'))
  if (!Array.isArray(entries) || !entries.every((entry) => typeof entry === 'string')) {
    throw new Error(`Blocked codes file ${url.pathname} is not a list of codes`)
  }
  return compileBlockedCodes(entries)
}
