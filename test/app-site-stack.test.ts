import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { AppSiteStack, digestHours } from '../lib/app-site-stack.js'
import { EdgeStack } from '../lib/edge-stack.js'
import { CLOUDFRONT_LOGGING_V2 } from '../lib/nag.js'
import { testApp, testBlockedCodesFile } from './helpers/app.js'

const CACHING_OPTIMIZED = '658327ea-f89d-4fab-a63d-7e88639e58f6'
const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad'
const ALL_VIEWER_EXCEPT_HOST_HEADER = 'b689b0a8-53d0-40ab-baf2-68738e2966ac'
const SECURITY_HEADERS = '67f7725c-6f97-4210-82d7-5512b31e9d03'

const config = loadConfig('test/fixtures/deploy.json')

function buildAppSite(stackConfig: DeployConfig): AppSiteStack {
  const app = testApp()
  const edge = new EdgeStack(app, 'Edge', {
    config: stackConfig,
    env: { account: '111111111111', region: 'us-east-1' },
  })
  return new AppSiteStack(app, 'Admin', {
    config: stackConfig,
    env: { account: '111111111111', region: 'eu-west-1' },
    appCertificate: edge.appCertificate,
    authCertificate: edge.authCertificate,
    webAclArn: edge.appWebAclArn,
    blockedCodesFile: testBlockedCodesFile(),
  })
}

function cfr3Reason(stack: AppSiteStack): string | undefined {
  return stack.distribution.node.metadata
    .filter((m) => m.type === 'aws:cdk:acknowledged-rules')
    .map((m) => (m.data as Record<string, string>)['Annotation::AwsSolutions-CFR3'])
    .find((reason) => reason !== undefined)
}

const appSite = buildAppSite(config)
const template = Template.fromStack(appSite)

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
  Origins: { CustomOriginConfig?: { OriginReadTimeout?: number } }[]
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

describe('AppSiteStack', () => {
  it('serves app.<domain> behind the app web ACL with no error rewrites', () => {
    const dist = distributionConfig()
    expect(dist.Aliases).toEqual(['app.example.com'])
    expect(dist.DefaultRootObject).toBe('index.html')
    expect(dist.WebACLId).toBeDefined()
    expect(dist.CustomErrorResponses).toBeUndefined()
  })

  it('waits one second longer than the app function on the function URL origin', () => {
    const origins = distributionConfig().Origins
    const custom = origins.filter((o) => o.CustomOriginConfig !== undefined)
    expect(custom).toHaveLength(1)
    expect(custom[0]!.CustomOriginConfig!.OriginReadTimeout).toBe(16)
    expect(origins.filter((o) => o.CustomOriginConfig === undefined)).toHaveLength(1)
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

  it('leaves icon and font files to the typed deployments', () => {
    template.hasResourceProperties('Custom::CDKBucketDeployment', {
      DistributionPaths: ['/*'],
      Exclude: ['*.ico', '*.png', 'fonts/*'],
    })
  })

  it('deploys the Inter font with its content type', () => {
    template.hasResourceProperties('Custom::CDKBucketDeployment', {
      Include: ['fonts/*.woff2'],
      SystemMetadata: Match.objectLike({ 'content-type': 'font/woff2' }),
      DistributionPaths: ['/fonts/*'],
    })
  })

  it('deploys the app icons with their content types', () => {
    const paths = ['/favicon.ico', '/favicon.svg', '/apple-touch-icon.png']
    template.hasResourceProperties('Custom::CDKBucketDeployment', {
      Include: ['*.ico'],
      SystemMetadata: Match.objectLike({ 'content-type': 'image/x-icon' }),
      DistributionPaths: paths,
    })
    template.hasResourceProperties('Custom::CDKBucketDeployment', {
      Include: ['*.png'],
      SystemMetadata: Match.objectLike({ 'content-type': 'image/png' }),
      DistributionPaths: paths,
    })
  })

  it('prunes only the icon and font types, never favicon.svg', () => {
    const includes = Object.values(template.findResources('Custom::CDKBucketDeployment'))
      .map((r) => (r.Properties as { Include?: string[] }).Include)
      .filter((i): i is string[] => i !== undefined)
    expect(includes.sort()).toEqual([['*.ico'], ['*.png'], ['fonts/*.woff2']])
  })

  it('creates the app and auth DNS records', () => {
    const records = recordSets()
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ Name: 'app.example.com.', Type: 'A' }),
        expect.objectContaining({ Name: 'app.example.com.', Type: 'AAAA' }),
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

describe('address key secret', () => {
  const NAME = 'shortlinks-example-com/address-key'

  function secret(): { id: string; body: Record<string, unknown> } {
    const found = Object.entries(template.findResources('AWS::SecretsManager::Secret'))
    expect(found).toHaveLength(1)
    const [id, body] = found[0] as [string, Record<string, unknown>]
    return { id, body }
  }

  it('is generated and retained', () => {
    const { body } = secret()
    const props = body.Properties as {
      Name: string
      GenerateSecretString: unknown
    }
    expect(props.Name).toBe(NAME)
    expect(props.GenerateSecretString).toMatchObject({
      PasswordLength: 64,
      ExcludePunctuation: true,
    })
    expect(body.DeletionPolicy).toBe('RetainExceptOnCreate')
    expect(body.UpdateReplacePolicy).toBe('Retain')
  })

  it('is readable by the app and jobs functions with the name in their env', () => {
    const { id } = secret()
    const roles = template.findResources('AWS::IAM::Policy', {
      Properties: {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: ['secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue'],
              Resource: { Ref: id },
            }),
          ]),
        },
      },
    })
    expect(Object.keys(roles)).toHaveLength(2)
    const withEnv = template.findResources('AWS::Lambda::Function', {
      Properties: {
        Environment: { Variables: Match.objectLike({ ADDRESS_KEY_SECRET: NAME }) },
      },
    })
    expect(Object.keys(withEnv)).toHaveLength(2)
  })
})

describe('cleanup schedule', () => {
  function jobsFunctionId(): string {
    const found = template.findResources('AWS::Lambda::Function', {
      Properties: { FunctionName: 'shortlinks-example-com-jobs' },
    })
    expect(Object.keys(found)).toHaveLength(1)
    return Object.keys(found)[0]!
  }

  it('invokes the jobs function daily in cleanup mode', () => {
    template.hasResourceProperties('AWS::Scheduler::Schedule', {
      Name: 'shortlinks-example-com-cleanup',
      ScheduleExpression: 'cron(0 3 * * ? *)',
      ScheduleExpressionTimezone: 'Asia/Dubai',
      Target: Match.objectLike({
        Arn: { 'Fn::GetAtt': [jobsFunctionId(), 'Arn'] },
        Input: '{"mode":"cleanup"}',
      }),
    })
  })

  it.each([
    [9, false, '9'],
    [9, 6, '3,9,15,21'],
    [9, 4, '1,5,9,13,17,21'],
    [0, 2, '0,2,4,6,8,10,12,14,16,18,20,22'],
    [23, 6, '5,11,17,23'],
  ] as const)('runs the digest from hour %i every %s hours at %s', (start, every, hours) => {
    expect(digestHours(start, every)).toBe(hours)
  })

  it('invokes the jobs function daily in digest mode', () => {
    template.hasResourceProperties('AWS::Scheduler::Schedule', {
      Name: 'shortlinks-example-com-digest',
      ScheduleExpression: 'cron(0 9 * * ? *)',
      ScheduleExpressionTimezone: 'Asia/Dubai',
      Target: Match.objectLike({
        Arn: { 'Fn::GetAtt': [jobsFunctionId(), 'Arn'] },
        Input: '{"mode":"digest"}',
      }),
    })
  })

  it('lets the jobs role list and delete users on the pool only', () => {
    const poolId = Object.keys(template.findResources('AWS::Cognito::UserPool'))[0]!
    const policies = Object.values(
      template.findResources('AWS::IAM::Policy') as Record<
        string,
        { Properties: { PolicyDocument: { Statement: { Action: unknown; Resource: unknown }[] } } }
      >,
    ).flatMap((p) => p.Properties.PolicyDocument.Statement)
    const cognitoStatements = policies.filter((s) =>
      JSON.stringify(s.Action).includes('cognito-idp:'),
    )
    expect(cognitoStatements).toEqual([
      {
        Action: ['cognito-idp:AdminDeleteUser', 'cognito-idp:ListUsers'],
        Effect: 'Allow',
        Resource: { 'Fn::GetAtt': [poolId, 'Arn'] },
      },
    ])
  })

  it('gives the jobs function the pool id and admin sub', () => {
    const poolId = Object.keys(template.findResources('AWS::Cognito::UserPool'))[0]!
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'shortlinks-example-com-jobs',
      Environment: {
        Variables: Match.objectLike({
          USER_POOL_ID: { Ref: poolId },
          ADMIN_GOOGLE_SUB: config.adminGoogleSub,
        }),
      },
    })
  })

  it('acknowledges CFR3 on the Free plan with the setting that turns access logs on', () => {
    expect(cfr3Reason(appSite)).toMatch(/Free plan.*access logs.*appPricingPlan/)
  })

  it('acknowledges CFR3 as logging v2 when the plan supports access logs', () => {
    const pro = buildAppSite({ ...config, appPricingPlan: 'pro' })
    expect(cfr3Reason(pro)).toBe(CLOUDFRONT_LOGGING_V2.reason)
  })
})

describe('AppSiteStack /connect route', () => {
  it('has no CloudFront Function with MCP off', () => {
    expect(template.findResources('AWS::CloudFront::Function')).toEqual({})
  })

  it('serves /connect from the default behaviour with MCP on', () => {
    const on = Template.fromStack(buildAppSite({ ...config, mcpEnabled: true }))
    const functions = Object.values(on.findResources('AWS::CloudFront::Function')) as {
      Properties: { Name: string }
    }[]
    expect(functions.map((f) => f.Properties.Name)).toEqual(['shortlinks-example-com-app-routes'])
    const dist = Object.values(on.findResources('AWS::CloudFront::Distribution'))[0] as {
      Properties: { DistributionConfig: DistributionConfig }
    }
    const def = dist.Properties.DistributionConfig.DefaultCacheBehavior as unknown as {
      FunctionAssociations: { EventType: string }[]
    }
    expect(def.FunctionAssociations).toHaveLength(1)
    expect(def.FunctionAssociations[0]!.EventType).toBe('viewer-request')
  })
})
