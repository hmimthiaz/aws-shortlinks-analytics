import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { AdminFunction } from '../lib/admin-function.js'
import { testApp } from './helpers/app.js'

const FUNCTION_NAME = 'shortlinks-example-com-admin-api'

function synth(config: DeployConfig): Template {
  const stack = new cdk.Stack(testApp(), 'Test', {
    env: { account: '111111111111', region: 'eu-west-1' },
  })
  new AdminFunction(stack, 'Admin', {
    config,
    linkTable: dynamodb.Table.fromTableName(stack, 'Links', 'shortlinks-example-com-data'),
    statsTable: dynamodb.Table.fromTableName(stack, 'Stats', 'shortlinks-example-com-stats'),
    userPoolId: 'eu-west-1_TestPool1',
    userPoolClientId: 'client123',
  })
  return Template.fromStack(stack)
}

const config = loadConfig('test/fixtures/deploy.json')
const template = synth(config)

interface Statement {
  Action: string | string[]
  Resource: unknown
}

interface Props {
  Role: { 'Fn::GetAtt': string[] }
  Runtime: string
  Architectures: string[]
  MemorySize: number
  Timeout: number
  ReservedConcurrentExecutions?: number
  Environment: { Variables: Record<string, string> }
  PolicyDocument: { Statement: Statement[] }
  AssumeRolePolicyDocument: unknown
}

interface Resource {
  Type: string
  Properties: Props
}

function adminFunction(t: Template): Resource {
  const found = t.findResources('AWS::Lambda::Function', {
    Properties: { FunctionName: FUNCTION_NAME },
  }) as Record<string, Resource>
  return Object.values(found)[0]!
}

interface Pair {
  action: string
  resource: unknown
}

function rolePairs(): Pair[] {
  const pairs: Pair[] = []
  for (const policy of Object.values(
    template.findResources('AWS::IAM::Policy') as Record<string, Resource>,
  )) {
    for (const st of policy.Properties.PolicyDocument.Statement) {
      const actions = Array.isArray(st.Action) ? st.Action : [st.Action]
      const resources: unknown[] = Array.isArray(st.Resource) ? st.Resource : [st.Resource]
      for (const action of actions) {
        for (const resource of resources) pairs.push({ action, resource })
      }
    }
  }
  return pairs
}

describe('AdminFunction', () => {
  it('configures the function', () => {
    const fn = adminFunction(template)
    expect(fn.Properties.Runtime).toBe('nodejs24.x')
    expect(fn.Properties.Architectures).toEqual(['arm64'])
    expect(fn.Properties.MemorySize).toBe(256)
    expect(fn.Properties.Timeout).toBe(10)
    expect(fn.Properties.ReservedConcurrentExecutions).toBeUndefined()
    expect(fn.Properties.Environment.Variables).toEqual({
      TABLE_NAME: 'shortlinks-example-com-data',
      STATS_TABLE_NAME: 'shortlinks-example-com-stats',
      TIME_ZONE: 'Asia/Dubai',
      DOMAIN: 'example.com',
      ADMIN_EMAIL: 'ops@example.com',
      USER_POOL_ID: 'eu-west-1_TestPool1',
      USER_POOL_CLIENT_ID: 'client123',
      ADMIN_ORIGIN: 'https://admin.example.com',
      AUTH_ORIGIN: 'https://auth.example.com',
    })
  })

  it('creates a one-month log group', () => {
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: `/aws/lambda/${FUNCTION_NAME}`,
      RetentionInDays: 30,
    })
  })

  it('creates an IAM-authenticated function URL', () => {
    template.hasResourceProperties('AWS::Lambda::Url', { AuthType: 'AWS_IAM' })
  })

  it('passes ADMIN_GOOGLE_SUB only when configured', () => {
    const withSub = adminFunction(synth({ ...config, adminGoogleSub: '1234567890' }))
    expect(withSub.Properties.Environment.Variables.ADMIN_GOOGLE_SUB).toBe('1234567890')
    expect(adminFunction(template).Properties.Environment.Variables).not.toHaveProperty(
      'ADMIN_GOOGLE_SUB',
    )
  })

  it('uses an explicit role without managed policies', () => {
    const fn = adminFunction(template)
    const roleId = fn.Properties.Role['Fn::GetAtt'][0]!
    const role = (template.toJSON().Resources as Record<string, Resource>)[roleId]!
    expect(role.Type).toBe('AWS::IAM::Role')
    expect(role.Properties).not.toHaveProperty('ManagedPolicyArns')
    expect(JSON.stringify(role.Properties.AssumeRolePolicyDocument)).toContain(
      'lambda.amazonaws.com',
    )
  })

  it('grants least privilege', () => {
    const pairs = rolePairs()
    const logGroupId = Object.keys(template.findResources('AWS::Logs::LogGroup'))[0]!
    const actions = new Set(pairs.map((p) => p.action))
    expect(actions).toEqual(
      new Set([
        'logs:CreateLogStream',
        'logs:PutLogEvents',
        'dynamodb:GetItem',
        'dynamodb:PutItem',
        'dynamodb:UpdateItem',
        'dynamodb:Scan',
        'dynamodb:Query',
      ]),
    )
    for (const { action, resource } of pairs) {
      expect(resource).not.toBe('*')
      const json = JSON.stringify(resource)
      if (action.startsWith('logs:')) {
        expect(resource).toEqual({ 'Fn::GetAtt': [logGroupId, 'Arn'] })
      } else if (action === 'dynamodb:Query') {
        expect(json).toContain('table/shortlinks-example-com-stats')
      } else {
        expect(json).toContain('table/shortlinks-example-com-data')
        expect(json).not.toContain('-stats')
      }
    }
  })
})
