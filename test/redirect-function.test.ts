import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { AppStack } from '../lib/app-stack.js'
import { EdgeStack } from '../lib/edge-stack.js'
import { testApp } from './helpers/app.js'

const env = { account: '111111111111', region: 'eu-west-1' }

function appStack(config: DeployConfig): AppStack {
  const app = testApp()
  const edge = new EdgeStack(app, 'Edge', {
    config,
    env: { account: env.account, region: 'us-east-1' },
  })
  return new AppStack(app, 'App', {
    env,
    config,
    certificate: edge.certificate,
    webAclArn: edge.webAclArn,
  })
}
const FUNCTION_NAME = 'shortlinks-example-com-redirect'

function synth(concurrency?: number): Template {
  const config = loadConfig('test/fixtures/deploy.json')
  if (concurrency !== undefined) {
    config.limits.redirectReservedConcurrency = concurrency
  }
  return Template.fromStack(appStack(config))
}

function redirectFunction(template: Template): Record<string, unknown> {
  const fns = template.findResources('AWS::Lambda::Function', {
    Properties: { FunctionName: FUNCTION_NAME },
  }) as Record<string, { Properties: Record<string, unknown> }>
  const entries = Object.values(fns)
  expect(entries).toHaveLength(1)
  return entries[0]?.Properties as Record<string, unknown>
}

describe('RedirectFunction', () => {
  it('configures the runtime, size, timeout and environment', () => {
    const template = synth()
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: FUNCTION_NAME,
      Runtime: 'nodejs24.x',
      Architectures: ['arm64'],
      MemorySize: 256,
      Timeout: 3,
      Environment: {
        Variables: {
          TABLE_NAME: { Ref: Object.keys(template.findResources('AWS::DynamoDB::Table'))[0] },
          SITE_BUCKET: { Ref: Object.keys(template.findResources('AWS::S3::Bucket'))[0] },
          SITE_DOMAIN: 'example.com',
          SITE_LASTMOD: Match.anyValue(),
        },
      },
    })
  })

  it('passes SITE_LASTMOD as a JSON object string', () => {
    const env = redirectFunction(synth()).Environment as { Variables: Record<string, string> }
    const parsed: unknown = JSON.parse(env.Variables.SITE_LASTMOD ?? '')
    expect(typeof parsed).toBe('object')
    expect(parsed).not.toBeNull()
  })

  it('makes the site files deployment depend on the redirect function', () => {
    const template = synth()
    const fnId = Object.keys(
      template.findResources('AWS::Lambda::Function', {
        Properties: { FunctionName: FUNCTION_NAME },
      }),
    )[0]
    const deployments = Object.values(
      template.findResources('Custom::CDKBucketDeployment') as Record<
        string,
        { DependsOn?: string[] }
      >,
    )
    expect(deployments.some((d) => d.DependsOn?.includes(fnId ?? ''))).toBe(true)
  })

  it('omits reserved concurrency when null and sets it when numeric', () => {
    expect(redirectFunction(synth())).not.toHaveProperty('ReservedConcurrentExecutions')
    expect(redirectFunction(synth(50))).toHaveProperty('ReservedConcurrentExecutions', 50)
  })

  it('exposes an IAM-authenticated function URL', () => {
    synth().hasResourceProperties('AWS::Lambda::Url', { AuthType: 'AWS_IAM' })
  })

  it('grants read-only access to the table and site pages', () => {
    const template = synth()
    const policies = template.findResources('AWS::IAM::Policy') as Record<
      string,
      { Properties: { PolicyDocument: { Statement: { Action: string | string[] }[] } } }
    >
    const redirectPolicy = Object.entries(policies).find(([id]) => id.includes('Redirect'))
    expect(redirectPolicy).toBeDefined()
    const statements = redirectPolicy?.[1].Properties.PolicyDocument.Statement ?? []
    const actions = statements.flatMap((s) => (Array.isArray(s.Action) ? s.Action : [s.Action]))
    expect(actions).toContain('dynamodb:GetItem')
    expect(actions).not.toContain('dynamodb:PutItem')
    expect(actions.some((a) => a.startsWith('s3:GetObject'))).toBe(true)
    expect(actions.some((a) => a.startsWith('s3:Put'))).toBe(false)
    expect(actions.some((a) => a.startsWith('s3:List'))).toBe(false)
    expect(actions.some((a) => a.startsWith('s3:GetBucket'))).toBe(false)
    const s3Statements = statements.filter((s) => JSON.stringify(s.Action).includes('s3:'))
    expect(s3Statements).toHaveLength(1)
    expect(s3Statements[0]?.Action).toBe('s3:GetObject')
    expect(JSON.stringify(s3Statements[0])).toContain('/site/*')
  })

  it('creates an explicit one-month log group', () => {
    synth().hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: `/aws/lambda/${FUNCTION_NAME}`,
      RetentionInDays: 30,
    })
  })
})
