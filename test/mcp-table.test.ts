import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { McpTable } from '../lib/mcp-table.js'
import { testApp } from './helpers/app.js'

function build(overrides: Record<string, unknown> = {}): Template {
  const stack = new cdk.Stack(testApp(), 'Test', {
    env: { account: '111111111111', region: 'eu-west-1' },
  })
  const config = { ...loadConfig('test/fixtures/deploy.json'), ...overrides }
  new McpTable(stack, 'Mcp', { config })
  return Template.fromStack(stack)
}

describe('McpTable', () => {
  it('creates an on-demand table with TTL and throughput maximums, deleted with its stack', () => {
    const template = build()
    template.resourceCountIs('AWS::DynamoDB::Table', 1)
    template.hasResource('AWS::DynamoDB::Table', {
      DeletionPolicy: 'Delete',
      Properties: {
        TableName: 'shortlinks-example-com-mcp',
        BillingMode: 'PAY_PER_REQUEST',
        TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
        OnDemandThroughput: { MaxReadRequestUnits: 40, MaxWriteRequestUnits: 20 },
      },
    })
  })

  it('takes the write maximum from config', () => {
    const template = build({ mcpTableMaxWritesPerSecond: 5 })
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      OnDemandThroughput: { MaxReadRequestUnits: 40, MaxWriteRequestUnits: 5 },
    })
  })
})
