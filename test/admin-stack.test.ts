import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { AdminStack } from '../lib/admin-stack.js'
import { EdgeStack } from '../lib/edge-stack.js'
import { testApp } from './helpers/app.js'

const CACHING_OPTIMIZED = '658327ea-f89d-4fab-a63d-7e88639e58f6'
const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad'
const ALL_VIEWER_EXCEPT_HOST_HEADER = 'b689b0a8-53d0-40ab-baf2-68738e2966ac'
const SECURITY_HEADERS = '67f7725c-6f97-4210-82d7-5512b31e9d03'

const config = loadConfig('test/fixtures/deploy.json')
const app = testApp()
const edge = new EdgeStack(app, 'Edge', {
  config,
  env: { account: '111111111111', region: 'us-east-1' },
})
const admin = new AdminStack(app, 'Admin', {
  config,
  env: { account: '111111111111', region: 'eu-west-1' },
  adminCertificate: edge.adminCertificate,
  authCertificate: edge.authCertificate,
  webAclArn: edge.adminWebAclArn,
})
const template = Template.fromStack(admin)

interface Behavior {
  PathPattern?: string
  CachePolicyId: string
  OriginRequestPolicyId?: string
  ResponseHeadersPolicyId?: string
  AllowedMethods?: string[]
}

interface DistributionConfig {
  Aliases: string[]
  DefaultRootObject?: string
  CustomErrorResponses?: unknown[]
  WebACLId?: unknown
  DefaultCacheBehavior: Behavior
  CacheBehaviors?: Behavior[]
}

function distributionConfig(): DistributionConfig {
  const distributions = template.findResources('AWS::CloudFront::Distribution')
  const values = Object.values(distributions) as {
    Properties: { DistributionConfig: DistributionConfig }
  }[]
  expect(values).toHaveLength(1)
  return values[0]!.Properties.DistributionConfig
}

function recordSets(): { Name: string; Type: string }[] {
  return Object.values(template.findResources('AWS::Route53::RecordSet')).map(
    (r) => (r as { Properties: { Name: string; Type: string } }).Properties,
  )
}

describe('AdminStack', () => {
  it('serves admin.<domain> behind the admin web ACL with no error rewrites', () => {
    const dist = distributionConfig()
    expect(dist.Aliases).toEqual(['admin.example.com'])
    expect(dist.DefaultRootObject).toBe('index.html')
    expect(dist.WebACLId).toBeDefined()
    expect(dist.CustomErrorResponses).toBeUndefined()
  })

  it('caches pages with managed policies on the default behaviour', () => {
    const def = distributionConfig().DefaultCacheBehavior
    expect(def.CachePolicyId).toBe(CACHING_OPTIMIZED)
    expect(def.ResponseHeadersPolicyId).toBe(SECURITY_HEADERS)
    expect(def.OriginRequestPolicyId).toBeUndefined()
  })

  it('routes /api/* uncached to the function with all methods', () => {
    const behaviors = distributionConfig().CacheBehaviors ?? []
    expect(behaviors).toHaveLength(1)
    const api = behaviors[0]!
    expect(api.PathPattern).toBe('/api/*')
    expect(api.CachePolicyId).toBe(CACHING_DISABLED)
    expect(api.OriginRequestPolicyId).toBe(ALL_VIEWER_EXCEPT_HOST_HEADER)
    expect(api.AllowedMethods).toEqual(expect.arrayContaining(['POST', 'PATCH', 'DELETE']))
  })

  it('uses origin access control for both origins', () => {
    const types = Object.values(template.findResources('AWS::CloudFront::OriginAccessControl'))
      .map(
        (r) =>
          (
            r as {
              Properties: { OriginAccessControlConfig: { OriginAccessControlOriginType: string } }
            }
          ).Properties.OriginAccessControlConfig.OriginAccessControlOriginType,
      )
      .sort()
    expect(types).toEqual(['lambda', 's3'])
    template.hasResourceProperties('AWS::Lambda::Permission', {
      Principal: 'cloudfront.amazonaws.com',
      Action: 'lambda:InvokeFunctionUrl',
    })
    template.hasResourceProperties('AWS::Lambda::Permission', {
      Principal: 'cloudfront.amazonaws.com',
      Action: 'lambda:InvokeFunction',
    })
  })

  it('creates no custom CloudFront policies', () => {
    template.resourceCountIs('AWS::CloudFront::CachePolicy', 0)
    template.resourceCountIs('AWS::CloudFront::OriginRequestPolicy', 0)
    template.resourceCountIs('AWS::CloudFront::ResponseHeadersPolicy', 0)
  })

  it('deploys the pages at the bucket root with no-cache and invalidates everything', () => {
    template.hasResourceProperties('Custom::CDKBucketDeployment', {
      DistributionPaths: ['/*'],
      SystemMetadata: { 'cache-control': 'no-cache' },
      DestinationBucketKeyPrefix: Match.absent(),
    })
  })

  it('creates the admin and auth DNS records', () => {
    const records = recordSets()
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ Name: 'admin.example.com.', Type: 'A' }),
        expect.objectContaining({ Name: 'admin.example.com.', Type: 'AAAA' }),
        expect.objectContaining({ Name: 'auth.example.com.', Type: 'A' }),
      ]),
    )
  })

  it('creates the Cognito pool and reads tables by name', () => {
    template.resourceCountIs('AWS::Cognito::UserPool', 1)
    template.resourceCountIs('AWS::Cognito::UserPoolClient', 1)
    template.resourceCountIs('AWS::Cognito::UserPoolDomain', 1)
    template.resourceCountIs('AWS::Cognito::UserPoolIdentityProvider', 1)
    template.resourceCountIs('AWS::DynamoDB::Table', 0)
  })
})
