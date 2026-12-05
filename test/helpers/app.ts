import { readFileSync } from 'node:fs'
import * as cdk from 'aws-cdk-lib'
import { loadBlockedCodes, writeBlockedCodesFile } from '../../config/blocked-codes-load.js'

export const TEST_BLOCKED_CODES = loadBlockedCodes('test/fixtures/blocked-codes.json')

export function testApp(): cdk.App {
  return new cdk.App({
    context: (JSON.parse(readFileSync('cdk.json', 'utf8')) as { context: Record<string, unknown> })
      .context,
  })
}

export function testBlockedCodesFile(): string {
  return writeBlockedCodesFile(TEST_BLOCKED_CODES)
}
