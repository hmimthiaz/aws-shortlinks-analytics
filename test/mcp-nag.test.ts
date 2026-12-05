import { Validations } from 'aws-cdk-lib'
import { AwsSolutionsChecks } from 'cdk-nag'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { buildApp } from '../lib/app.js'
import { TEST_BLOCKED_CODES, testApp } from './helpers/app.js'

const base = loadConfig('test/fixtures/deploy-mcp.json')

function synthWithNag(config: DeployConfig): () => void {
  const { app } = buildApp(config, TEST_BLOCKED_CODES, testApp())
  Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }))
  return () => app.synth()
}

describe('cdk-nag over the MCP-enabled app', () => {
  it('passes on the free plan', () => {
    expect(synthWithNag(base)).not.toThrow()
  })

  it('passes on the pro plan', () => {
    const pro: DeployConfig = {
      ...base,
      mcpPricingPlan: 'pro',
      mcpDistributionId: 'E1ABCDEFGHIJKL',
    }
    expect(synthWithNag(pro)).not.toThrow()
  })

  it('passes on the pro plan in us-east-1', () => {
    const pro: DeployConfig = {
      ...base,
      region: 'us-east-1',
      mcpPricingPlan: 'pro',
      mcpDistributionId: 'E1ABCDEFGHIJKL',
    }
    expect(synthWithNag(pro)).not.toThrow()
  })
})
