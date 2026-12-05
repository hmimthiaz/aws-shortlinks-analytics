import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { type DeployConfig, mcpCallsPerDay } from '../config/schema.js'
import { NEUTRAL_SITE } from '../config/site-load.js'
import { createHandler } from '../functions/redirect/handler.js'
import { AppStack } from '../lib/app-stack.js'
import { EdgeStack } from '../lib/edge-stack.js'
import { siteHosts } from '../lib/naming.js'
import { siteValuesFromConfig } from '../lib/site-bucket.js'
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

function synth(concurrency?: number, overrides: Partial<DeployConfig> = {}): Template {
  const config = { ...loadConfig('test/fixtures/deploy.json'), ...overrides }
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
          MCP_PUBLISHED: 'false',
          ALLOW_AI_TRAINING: 'false',
        },
      },
    })
  })

  describe('with MCP enabled but unpublished', () => {
    const rollout = { mcpEnabled: true, mcpPublished: false }
    const env = (
      redirectFunction(synth(undefined, rollout)).Environment as {
        Variables: Record<string, string>
      }
    ).Variables

    it('tells the function MCP is unpublished and leaves /mcp out of its lastmod', () => {
      expect(env.MCP_PUBLISHED).toBe('false')
      expect(env.SITE_LASTMOD).not.toContain('/mcp')
    })

    it('gives the site no MCP values', () => {
      const config = { ...loadConfig('test/fixtures/deploy.json'), ...rollout }
      expect(siteValuesFromConfig(config, NEUTRAL_SITE, 2026).mcp).toBeUndefined()
    })

    it('serves robots.txt and the sitemap without /mcp', async () => {
      const handle = createHandler({
        routes: { domain: env.SITE_DOMAIN ?? '', mcpPublished: env.MCP_PUBLISHED === 'true' },
        allowAiTraining: env.ALLOW_AI_TRAINING === 'true',
        getLink: () => Promise.resolve(undefined),
        getOwner: () => Promise.resolve('unknown'),
        getPage: (name) => Promise.resolve(name),
      })
      for (const path of ['/robots.txt', '/sitemap.xml']) {
        const res = await handle({
          rawPath: path,
          requestContext: { http: { method: 'GET' } },
        } as unknown as APIGatewayProxyEventV2)
        expect(res.statusCode).toBe(200)
        expect(res.body, path).not.toContain('/mcp')
      }
    })
  })

  it('gives the site MCP values once published', () => {
    const config = {
      ...loadConfig('test/fixtures/deploy.json'),
      mcpEnabled: true,
      mcpPublished: true,
      mcpPaused: true,
    }
    expect(siteValuesFromConfig(config, NEUTRAL_SITE, 2026).mcp).toEqual({
      host: siteHosts(config.domain, config.subdomains).mcp,
      paused: true,
      callsPerDay: mcpCallsPerDay(config),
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
