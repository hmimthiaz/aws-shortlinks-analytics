import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { McpDistribution } from '../lib/mcp-distribution.js'
import { McpFunction } from '../lib/mcp-function.js'
import { McpTable } from '../lib/mcp-table.js'
import { testApp } from './helpers/app.js'

const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad'
const ALL_VIEWER_EXCEPT_HOST_HEADER = 'b689b0a8-53d0-40ab-baf2-68738e2966ac'
const SECURITY_HEADERS = '67f7725c-6f97-4210-82d7-5512b31e9d03'
const VERSION_ID = 'a1b2c3d4-0000-1111-2222-333344445555'
const SECRET_REF = '{{resolve:secretsmanager:shortlinks-example-com/mcp-origin:SecretString::'

const base: DeployConfig = { ...loadConfig('test/fixtures/deploy.json'), mcpEnabled: true }

function synth(overrides: Partial<DeployConfig>): Template {
  const config = { ...base, ...overrides }
  const stack = new cdk.Stack(testApp(), 'Test', {
    env: { account: '111111111111', region: 'eu-west-1' },
  })
  const table = new McpTable(stack, 'Table', { config })
  const fn = new McpFunction(stack, 'Fn', { config, mcpTable: table.table })
  new McpDistribution(stack, 'Distribution', {
    config,
    fn,
    certificate: acm.Certificate.fromCertificateArn(
      stack,
      'Cert',
      'arn:aws:acm:us-east-1:111111111111:certificate/00000000-0000-0000-0000-000000000000',
    ),
    webAclArn: 'arn:aws:wafv2:us-east-1:111111111111:global/webacl/mcp/abc',
  })
  return Template.fromStack(stack)
}

const free = synth({ mcpPricingPlan: 'free' })
const pro = synth({ mcpPricingPlan: 'pro' })

interface Behavior {
  PathPattern?: string
  CachePolicyId: string
  OriginRequestPolicyId: string
  FunctionAssociations?: { EventType: string }[]
  ResponseHeadersPolicyId: unknown
}

interface DistributionConfig {
  Aliases: string[]
  DefaultCacheBehavior: Behavior
  CacheBehaviors: Behavior[]
  Origins: { OriginCustomHeaders: { HeaderName: string; HeaderValue: unknown }[] }[]
}

function distributionConfig(t: Template): DistributionConfig {
  const found = Object.values(t.findResources('AWS::CloudFront::Distribution')) as {
    Properties: { DistributionConfig: DistributionConfig }
  }[]
  expect(found).toHaveLength(1)
  return found[0]!.Properties.DistributionConfig
}

interface FunctionProps {
  Name: string
  FunctionCode: string
  FunctionConfig: { KeyValueStoreAssociations?: unknown[] }
}

function tokenFunction(t: Template): FunctionProps {
  const found = Object.values(t.findResources('AWS::CloudFront::Function')) as {
    Properties: FunctionProps
  }[]
  expect(found).toHaveLength(1)
  return found[0]!.Properties
}

function originHeader(t: Template): string {
  const header = distributionConfig(t).Origins[0]!.OriginCustomHeaders.find(
    (h) => h.HeaderName === 'x-origin-verify',
  )
  return JSON.stringify(header?.HeaderValue)
}

describe('McpDistribution', () => {
  it('serves the mcp host with caching off and all viewer headers but Host forwarded', () => {
    const dist = distributionConfig(free)
    expect(dist.Aliases).toEqual(['mcp.example.com'])
    const behaviors = [dist.DefaultCacheBehavior, ...dist.CacheBehaviors]
    expect(behaviors).toHaveLength(2)
    for (const b of behaviors) {
      expect(b.CachePolicyId).toBe(CACHING_DISABLED)
      expect(b.OriginRequestPolicyId).toBe(ALL_VIEWER_EXCEPT_HOST_HEADER)
    }
  })

  it('runs the token check on /mcp at viewer request', () => {
    const mcp = distributionConfig(pro).CacheBehaviors.find((b) => b.PathPattern === '/mcp')
    expect(mcp?.FunctionAssociations).toHaveLength(1)
    expect(mcp?.FunctionAssociations?.[0]?.EventType).toBe('viewer-request')
    expect(distributionConfig(pro).DefaultCacheBehavior.FunctionAssociations).toBeUndefined()
  })

  it('checks signatures against a key store on pro', () => {
    const fn = tokenFunction(pro)
    expect(fn.Name).toBe('shortlinks-example-com-mcp-token')
    expect(fn.FunctionConfig.KeyValueStoreAssociations).toHaveLength(1)
    expect(fn.FunctionCode).toContain('https://mcp.example.com/mcp')
    expect(fn.FunctionCode).toContain('kvs')
    pro.resourceCountIs('AWS::CloudFront::KeyValueStore', 1)
    pro.hasResourceProperties('AWS::CloudFront::KeyValueStore', {
      Name: 'shortlinks-example-com-mcp-keys',
    })
  })

  it('checks token shape only, with no key store, on free', () => {
    const fn = tokenFunction(free)
    expect(fn.Name).toBe('shortlinks-example-com-mcp-token')
    expect(fn.FunctionConfig.KeyValueStoreAssociations).toBeUndefined()
    expect(fn.FunctionCode).not.toContain('kvs')
    free.resourceCountIs('AWS::CloudFront::KeyValueStore', 0)
  })

  it('keeps the managed security headers on /mcp on free, which refuses a custom policy', () => {
    free.resourceCountIs('AWS::CloudFront::ResponseHeadersPolicy', 0)
    const dist = distributionConfig(free)
    const mcp = dist.CacheBehaviors.find((b) => b.PathPattern === '/mcp')
    expect(mcp?.ResponseHeadersPolicyId).toBe(SECURITY_HEADERS)
    expect(dist.DefaultCacheBehavior.ResponseHeadersPolicyId).toBe(SECURITY_HEADERS)
  })

  it('restores www-authenticate on /mcp only on pro, keeping the security headers', () => {
    const policies = pro.findResources('AWS::CloudFront::ResponseHeadersPolicy')
    const [logicalId, policy] = Object.entries(policies)[0]!
    expect(Object.keys(policies)).toHaveLength(1)
    expect(policy).toEqual({
      Type: 'AWS::CloudFront::ResponseHeadersPolicy',
      Properties: {
        ResponseHeadersPolicyConfig: {
          Name: 'shortlinks-example-com-mcp-headers',
          CustomHeadersConfig: {
            Items: [
              {
                Header: 'www-authenticate',
                Value:
                  'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"',
                Override: false,
              },
            ],
          },
          RemoveHeadersConfig: { Items: [{ Header: 'x-amzn-remapped-www-authenticate' }] },
          SecurityHeadersConfig: {
            ContentTypeOptions: { Override: true },
            FrameOptions: { FrameOption: 'SAMEORIGIN', Override: false },
            ReferrerPolicy: { ReferrerPolicy: 'strict-origin-when-cross-origin', Override: false },
            StrictTransportSecurity: { AccessControlMaxAgeSec: 31536000, Override: false },
            XSSProtection: { Protection: true, ModeBlock: true, Override: false },
          },
        },
      },
    })
    const dist = distributionConfig(pro)
    const mcp = dist.CacheBehaviors.find((b) => b.PathPattern === '/mcp')
    expect(mcp?.ResponseHeadersPolicyId).toEqual({ Ref: logicalId })
    expect(dist.DefaultCacheBehavior.ResponseHeadersPolicyId).toBe(SECURITY_HEADERS)
  })

  it('references the origin secret without its value', () => {
    const json = JSON.stringify(free.toJSON())
    expect(json).toContain('{{resolve:secretsmanager:shortlinks-example-com/mcp-origin')
    expect(json).not.toMatch(/"[A-Za-z0-9_-]{64}"/)
    const header = originHeader(free)
    expect(header).toContain(SECRET_REF)
    expect(header).not.toContain(VERSION_ID)
  })

  it('pins the origin secret version when configured', () => {
    const header = originHeader(synth({ mcpOriginSecretVersionId: VERSION_ID }))
    expect(header).toContain(SECRET_REF)
    expect(header).toContain(VERSION_ID)
  })

  it('points A and AAAA records at the distribution', () => {
    for (const type of ['A', 'AAAA']) {
      free.hasResourceProperties('AWS::Route53::RecordSet', {
        Name: 'mcp.example.com.',
        Type: type,
      })
    }
  })
})
