import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { FetcherFunction } from '../lib/fetcher-function.js'
import { testApp } from './helpers/app.js'

const FUNCTION_NAME = 'shortlinks-example-com-fetcher'

function synth(config: DeployConfig): Template {
  const stack = new cdk.Stack(testApp(), 'Test', {
    env: { account: '111111111111', region: 'eu-west-1' },
  })
  new FetcherFunction(stack, 'Fetcher', { config })
  return Template.fromStack(stack)
}

const config = loadConfig('test/fixtures/deploy.json')
const template = synth(config)

interface Statement {
  Action: string | string[]
  Resource: unknown
}

function fetcherFunction(t: Template) {
  const found = t.findResources('AWS::Lambda::Function', {
    Properties: { FunctionName: FUNCTION_NAME },
  }) as Record<string, { Properties: Record<string, unknown> }>
  return Object.values(found)[0]!
}

describe('FetcherFunction', () => {
  it('configures the function', () => {
    const { Properties } = fetcherFunction(template)
    expect(Properties.FunctionName).toBe(FUNCTION_NAME)
    expect(Properties.Runtime).toBe('nodejs24.x')
    expect(Properties.Architectures).toEqual(['arm64'])
    expect(Properties.MemorySize).toBe(256)
    expect(Properties.Timeout).toBe(config.limits.fetcherFunctionTimeoutSeconds)
    expect(Properties.Environment).toBeUndefined()
    expect(Properties.ReservedConcurrentExecutions).toBeUndefined()
  })

  it('takes reserved concurrency from config', () => {
    const custom = { ...config, limits: { ...config.limits, fetcherReservedConcurrency: 3 } }
    expect(fetcherFunction(synth(custom)).Properties.ReservedConcurrentExecutions).toBe(3)
  })

  it('has a one month log group, no managed policies, and no function URL', () => {
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: `/aws/lambda/${FUNCTION_NAME}`,
      RetentionInDays: 30,
    })
    const roles = template.findResources('AWS::IAM::Role') as Record<
      string,
      { Properties: { ManagedPolicyArns?: unknown } }
    >
    for (const role of Object.values(roles)) {
      expect(role.Properties.ManagedPolicyArns).toBeUndefined()
    }
    template.resourceCountIs('AWS::Lambda::Url', 0)
  })

  it('can only write its own logs', () => {
    const logGroupId = Object.keys(template.findResources('AWS::Logs::LogGroup'))[0]!
    const statements = Object.values(
      template.findResources('AWS::IAM::Policy') as Record<
        string,
        { Properties: { PolicyDocument: { Statement: Statement[] } } }
      >,
    ).flatMap((p) => p.Properties.PolicyDocument.Statement)
    const actions = new Set(
      statements.flatMap((s) => (Array.isArray(s.Action) ? s.Action : [s.Action])),
    )
    expect(actions).toEqual(new Set(['logs:CreateLogStream', 'logs:PutLogEvents']))
    for (const s of statements) {
      expect(s.Resource).toEqual({ 'Fn::GetAtt': [logGroupId, 'Arn'] })
    }
  })
})
