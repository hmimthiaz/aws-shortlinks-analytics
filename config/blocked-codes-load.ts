import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { compileBlockedCodes } from '../src/shared/blocked-codes.js'

const DEFAULT_BLOCKED_CODES_PATH = 'config/blocked-codes.json'

const blockedCodesSchema = z.strictObject({
  credits: z.array(z.string()).optional(),
  groups: z.record(z.string(), z.array(z.string())),
})

export function blockedCodesPath(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.SHORTLINKS_BLOCKED_CODES ?? DEFAULT_BLOCKED_CODES_PATH)
}

function readJson(path: string): unknown {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new Error(
        `Missing blocked codes file ${path}: copy config/blocked-codes.example.json`,
        { cause: error },
      )
    }
    throw error
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Cannot read blocked codes file ${path}: ${reason}.`, { cause: error })
  }
}

export function loadBlockedCodes(path: string): string[] {
  const result = blockedCodesSchema.safeParse(readJson(path))
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`,
    )
    throw new Error(`Invalid blocked codes file ${path}:\n${lines.join('\n')}`)
  }
  const entries = Object.values(result.data.groups).flat()
  compileBlockedCodes(entries)
  return entries
}

export function writeBlockedCodesFile(entries: readonly string[]): string {
  const path = join(mkdtempSync(join(tmpdir(), 'blocked-codes-')), 'blocked-codes.json')
  if (/[\s'"]/.test(path)) throw new Error(`Blocked codes file path has unsafe characters: ${path}`)
  writeFileSync(path, JSON.stringify(entries))
  return path
}
