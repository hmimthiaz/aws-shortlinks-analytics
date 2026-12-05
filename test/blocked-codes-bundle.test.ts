import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { buildApp } from '../lib/app.js'
import { blockedCodesHooks } from '../lib/blocked-codes-bundling.js'
import { TEST_BLOCKED_CODES, testApp } from './helpers/app.js'

const entries = TEST_BLOCKED_CODES
const built = buildApp(loadConfig('test/fixtures/deploy-mcp.json'), entries, testApp())
const directory = built.app.synth().directory

function shippedList(stack: cdk.Stack, functionName: string): unknown {
  const functions = Template.fromStack(stack).findResources('AWS::Lambda::Function', {
    Properties: { FunctionName: functionName },
  })
  const [fn] = Object.values(functions) as { Properties: { Code: { S3Key: string } } }[]
  if (!fn) throw new Error(`No function named ${functionName}`)
  const hash = fn.Properties.Code.S3Key.replace(/\.zip$/, '')
  return JSON.parse(readFileSync(join(directory, `asset.${hash}`, 'blocked-codes.json'), 'utf8'))
}

describe('blocked codes bundle', () => {
  it('ships the list next to the app function', () => {
    expect(shippedList(built.appSite, 'shortlinks-example-com-admin-api')).toEqual(entries)
  })

  it('ships the list next to the MCP function', () => {
    if (!built.mcp) throw new Error('MCP is not enabled in the fixture')
    expect(shippedList(built.mcp, 'shortlinks-example-com-mcp')).toEqual(entries)
  })

  it('refuses a file path with a quote', () => {
    expect(() => blockedCodesHooks("/tmp/it's/blocked-codes.json")).toThrow(/quote/)
  })

  it('refuses an output directory with a quote', () => {
    const hooks = blockedCodesHooks('/tmp/blocked-codes.json')
    expect(() => hooks.afterBundling('/in', "/out/it's")).toThrow(/quote/)
  })
})
