import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { McpEdgeStack } from '../lib/mcp-edge-stack.js'
import { testApp } from './helpers/app.js'

const base = loadConfig('test/fixtures/deploy.json')

function build(overrides: Partial<DeployConfig>) {
  const config = { ...base, mcpEnabled: true, ...overrides }
  const stack = new McpEdgeStack(testApp(), 'McpEdge', {
    config,
    env: { account: '111111111111', region: 'us-east-1' },
  })
  return { stack, template: Template.fromStack(stack) }
}

describe('McpEdgeStack', () => {
  it('creates the mcp certificate and a web ACL with one rate rule on free', () => {
    const { template } = build({ region: 'eu-west-1' })
    template.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: 'mcp.example.com',
    })
    template.hasResourceProperties('AWS::WAFv2::WebACL', {
      Name: 'shortlinks-example-com-mcp-acl',
      Rules: [
        Match.objectLike({
          Name: 'mcp-rate-limit-per-ip',
          Statement: { RateBasedStatement: Match.objectLike({ Limit: 2000 }) },
        }),
      ],
    })
    const acls = template.findResources('AWS::WAFv2::WebACL') as Record<
      string,
      { Properties: { Rules: unknown[] } }
    >
    expect(Object.values(acls)[0]?.Properties.Rules).toHaveLength(1)
  })

  it('uses direct refs and no SSM parameters when the region is not us-east-1', () => {
    const { stack, template } = build({ region: 'eu-west-1' })
    template.resourceCountIs('AWS::SSM::Parameter', 0)
    expect(stack.edgeRefs().kind).toBe('direct')
  })

  it('writes parameters and no exports when the region is us-east-1', () => {
    const { stack, template } = build({ region: 'us-east-1' })
    template.resourceCountIs('AWS::SSM::Parameter', 2)
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/shortlinks-example-com/mcp-edge/certificate-arn',
    })
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/shortlinks-example-com/mcp-edge/web-acl-arn',
    })
    expect(stack.edgeRefs()).toEqual({ kind: 'parameters' })
    const outputs = (template.toJSON().Outputs ?? {}) as Record<string, { Export?: unknown }>
    expect(Object.values(outputs).filter((o) => o.Export)).toHaveLength(0)
  })

  it('adds the oauth path rate rule on pro', () => {
    const { template } = build({ mcpPricingPlan: 'pro', mcpDistributionId: 'E1ABCDEFGHIJKL' })
    const acls = template.findResources('AWS::WAFv2::WebACL') as Record<
      string,
      { Properties: { Rules: unknown[] } }
    >
    expect(Object.values(acls)[0]?.Properties.Rules).toHaveLength(2)
    template.hasResourceProperties('AWS::WAFv2::WebACL', {
      Rules: Match.arrayWith([
        Match.objectLike({
          Name: 'mcp-oauth-rate-limit-per-ip',
          Priority: 1,
          Statement: {
            RateBasedStatement: Match.objectLike({
              Limit: 300,
              ScopeDownStatement: {
                ByteMatchStatement: Match.objectLike({
                  SearchString: '/oauth/',
                  PositionalConstraint: 'STARTS_WITH',
                }),
              },
            }),
          },
        }),
      ]),
    })
  })
})
