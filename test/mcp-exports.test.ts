import type * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { buildApp } from '../lib/app.js'
import { TEST_BLOCKED_CODES, testApp } from './helpers/app.js'

const fixture = loadConfig('test/fixtures/deploy-mcp.json')

function valuesOf(intrinsic: string, node: unknown): unknown[] {
  if (Array.isArray(node)) return (node as unknown[]).flatMap((item) => valuesOf(intrinsic, item))
  if (node === null || typeof node !== 'object') return []
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    key === intrinsic ? [value] : valuesOf(intrinsic, value),
  )
}

const importValues = (node: unknown): unknown[] => valuesOf('Fn::ImportValue', node)

function exportsOf(template: Record<string, unknown>): string[] {
  const outputs = (template.Outputs ?? {}) as Record<string, { Export?: unknown }>
  return Object.keys(outputs).filter((name) => outputs[name]?.Export !== undefined)
}

function json(stack: cdk.Stack): Record<string, unknown> {
  return Template.fromStack(stack).toJSON()
}

describe.each([
  ['cross-region', fixture],
  ['same region as McpEdge', { ...fixture, region: 'us-east-1' } satisfies DeployConfig],
])('MCP stacks with %s layout', (_layout, config) => {
  const built = buildApp(config, TEST_BLOCKED_CODES, testApp())
  const { mcpEdge, mcp } = built
  if (!mcpEdge || !mcp) throw new Error('MCP stacks missing')
  const mcpNames = [mcpEdge.stackName, mcp.stackName, 'McpEdge', 'Mcp']

  it('McpEdge and Mcp neither export nor import values', () => {
    for (const stack of [mcpEdge, mcp]) {
      const template = json(stack)
      expect(exportsOf(template)).toEqual([])
      expect(importValues(template)).toEqual([])
    }
  })

  it('App, Admin and Logs import nothing from the MCP stacks', () => {
    for (const stack of [built.main, built.appSite, built.logs]) {
      const imports = importValues(json(stack)).map((value) => JSON.stringify(value))
      expect(imports.filter((value) => mcpNames.some((name) => value.includes(name)))).toEqual([])
    }
  })
})

describe('MCP stacks in the same region', () => {
  it('Mcp reads the edge ARNs from SSM, not from McpEdge outputs', () => {
    const { mcp } = buildApp({ ...fixture, region: 'us-east-1' }, TEST_BLOCKED_CODES, testApp())
    if (!mcp) throw new Error('Mcp stack missing')
    expect(valuesOf('Fn::GetStackOutput', json(mcp))).toEqual([])
  })
})
