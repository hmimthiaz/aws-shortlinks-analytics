import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { AppFunction } from '../lib/app-function.js'
import { parseSettings, settingsFromConfig } from '../src/shared/settings.js'
import { testApp, testBlockedCodesFile } from './helpers/app.js'

const FUNCTION_NAME = 'shortlinks-example-com-admin-api'

function synth(config: DeployConfig): Template {
  const stack = new cdk.Stack(testApp(), 'Test', {
    env: { account: '111111111111', region: 'eu-west-1' },
  })
  new AppFunction(stack, 'App', {
    config,
    linkTable: dynamodb.Table.fromTableName(stack, 'Links', 'shortlinks-example-com-data'),
    statsTable: dynamodb.Table.fromTableName(stack, 'Stats', 'shortlinks-example-com-stats'),
    userPoolId: 'eu-west-1_TestPool1',
    userPoolClientId: 'client123',
    blockedCodesFile: testBlockedCodesFile(),
  })
  return Template.fromStack(stack)
}

const config = loadConfig('test/fixtures/deploy.json')

const SES_RESOURCES = [
  'arn:aws:ses:eu-west-1:111111111111:configuration-set/shortlinks-example-com-mail',
  'arn:aws:ses:eu-west-1:111111111111:identity/mail.example.com',
]
const template = synth(config)

const RECAPTCHA = {
  projectId: 'example-project',
  siteKey: '6LcExampleSiteKey000000000000000',
  minScore: 0.5,
  publishForm: true,
  wafRule: true,
}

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

function appFunction(t: Template): Resource {
  const found = t.findResources('AWS::Lambda::Function', {
    Properties: { FunctionName: FUNCTION_NAME },
  }) as Record<string, Resource>
  return Object.values(found)[0]!
}

interface Pair {
  action: string
  resource: unknown
}

function rolePairs(t: Template = template): Pair[] {
  const pairs: Pair[] = []
  for (const policy of Object.values(
    t.findResources('AWS::IAM::Policy') as Record<string, Resource>,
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

describe('AppFunction', () => {
  it('takes the timeout from config', () => {
    const custom = { ...config, limits: { ...config.limits, appFunctionTimeoutSeconds: 20 } }
    expect(appFunction(synth(custom)).Properties.Timeout).toBe(20)
  })

  it('takes reserved concurrency from config', () => {
    const custom = { ...config, limits: { ...config.limits, appReservedConcurrency: 5 } }
    expect(appFunction(synth(custom)).Properties.ReservedConcurrentExecutions).toBe(5)
  })

  it('configures the function', () => {
    const fn = appFunction(template)
    expect(fn.Properties.Runtime).toBe('nodejs24.x')
    expect(fn.Properties.Architectures).toEqual(['arm64'])
    expect(fn.Properties.MemorySize).toBe(256)
    expect(fn.Properties.Timeout).toBe(15)
    expect(fn.Properties.ReservedConcurrentExecutions).toBeUndefined()
    expect(fn.Properties.Environment.Variables).toEqual({
      TABLE_NAME: 'shortlinks-example-com-data',
      STATS_TABLE_NAME: 'shortlinks-example-com-stats',
      TIME_ZONE: 'Asia/Dubai',
      DOMAIN: 'example.com',
      ADMIN_EMAIL: 'ops@example.com',
      ADMIN_GOOGLE_SUB: '1234567890',
      USER_POOL_ID: 'eu-west-1_TestPool1',
      USER_POOL_CLIENT_ID: 'client123',
      APP_ORIGIN: 'https://app.example.com',
      AUTH_ORIGIN: 'https://auth.example.com',
      SETTINGS: expect.any(String) as string,
      FETCHER_FUNCTION: 'shortlinks-example-com-fetcher',
      JOBS_FUNCTION: 'shortlinks-example-com-jobs',
      WEB_RISK_SECRET: 'shortlinks-example-com/web-risk',
      MAIL_CONFIG_SET: 'shortlinks-example-com-mail',
      ALERT_EMAIL: 'ops@example.com',
    })
  })

  it('passes the runtime settings as one small JSON variable', () => {
    const env = appFunction(template).Properties.Environment.Variables
    expect(parseSettings(env.SETTINGS!)).toEqual(
      settingsFromConfig(config, { app: 'app.example.com' }),
    )
    expect(env.SETTINGS!.length).toBeLessThan(2048)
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

  it('passes ADMIN_GOOGLE_SUB', () => {
    const withSub = appFunction(synth({ ...config, adminGoogleSub: '42' }))
    expect(withSub.Properties.Environment.Variables.ADMIN_GOOGLE_SUB).toBe('42')
  })

  it('uses an explicit role without managed policies', () => {
    const fn = appFunction(template)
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
        'dynamodb:BatchGetItem',
        'dynamodb:PutItem',
        'dynamodb:UpdateItem',
        'dynamodb:Query',
        'dynamodb:DeleteItem',
        'dynamodb:ConditionCheckItem',
        'lambda:InvokeFunction',
        'secretsmanager:GetSecretValue',
        'ses:SendEmail',
        'ses:SendRawEmail',
      ]),
    )
    for (const { action, resource } of pairs) {
      expect(resource).not.toBe('*')
      const json = JSON.stringify(resource)
      if (action.startsWith('logs:')) {
        expect(resource).toEqual({ 'Fn::GetAtt': [logGroupId, 'Arn'] })
      } else if (action.startsWith('lambda:')) {
        expect(
          json.includes('function:shortlinks-example-com-fetcher') ||
            json.includes('function:shortlinks-example-com-jobs'),
        ).toBe(true)
      } else if (action.startsWith('secretsmanager:')) {
        expect(json).toContain('secret:shortlinks-example-com/web-risk-??????')
      } else if (action.startsWith('ses:')) {
        expect(['ses:SendEmail', 'ses:SendRawEmail']).toContain(action)
        expect(SES_RESOURCES).toContainEqual(resource)
      } else if (action === 'dynamodb:Query') {
        expect(
          json.includes('table/shortlinks-example-com-stats') ||
            json.includes('table/shortlinks-example-com-data"') ||
            json.includes('table/shortlinks-example-com-data/index/gsi1"') ||
            json.includes('table/shortlinks-example-com-data/index/gsi2"'),
        ).toBe(true)
      } else {
        expect(json).toContain('table/shortlinks-example-com-data')
        expect(json).not.toContain('-stats')
      }
    }
  })

  it('grants dynamodb:Query on the all-links index gsi2', () => {
    const roleId = appFunction(template).Properties.Role['Fn::GetAtt'][0]!
    const statements = Object.values(
      template.findResources('AWS::IAM::Policy') as Record<string, Resource>,
    )
      .filter((p) => JSON.stringify(p.Properties).includes(`"Ref":"${roleId}"`))
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
    const gsi2 = statements.filter((s) =>
      JSON.stringify(s.Resource).includes('table/shortlinks-example-com-data/index/gsi2"'),
    )
    expect(gsi2).toHaveLength(1)
    expect(gsi2[0]!.Action).toBe('dynamodb:Query')
  })

  it('grants ses:SendEmail and ses:SendRawEmail on the mail identity and configuration set only', () => {
    const roleId = appFunction(template).Properties.Role['Fn::GetAtt'][0]!
    const statements = Object.values(
      template.findResources('AWS::IAM::Policy') as Record<string, Resource>,
    )
      .filter((p) => JSON.stringify(p.Properties).includes(`"Ref":"${roleId}"`))
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
    const ses = statements.filter((s) => JSON.stringify(s.Action).includes('ses:'))
    expect(ses).toHaveLength(1)
    expect(ses[0]!.Action).toEqual(['ses:SendEmail', 'ses:SendRawEmail'])
    expect(ses[0]!.Resource).toEqual(SES_RESOURCES)
  })

  it('reads the reCAPTCHA secret only when recaptcha is configured', () => {
    expect(appFunction(template).Properties.Environment.Variables).not.toHaveProperty(
      'RECAPTCHA_SECRET',
    )
    expect(JSON.stringify(rolePairs())).not.toContain('recaptcha')

    const withRecaptcha = synth({ ...config, recaptcha: RECAPTCHA })
    expect(appFunction(withRecaptcha).Properties.Environment.Variables.RECAPTCHA_SECRET).toBe(
      'shortlinks-example-com/recaptcha',
    )
    const secrets = rolePairs(withRecaptcha)
      .filter((p) => p.action === 'secretsmanager:GetSecretValue')
      .map((p) => p.resource)
    expect(secrets).toHaveLength(2)
    expect(secrets).toEqual(
      expect.arrayContaining([
        'arn:aws:secretsmanager:eu-west-1:111111111111:secret:shortlinks-example-com/web-risk-??????',
        'arn:aws:secretsmanager:eu-west-1:111111111111:secret:shortlinks-example-com/recaptcha-??????',
      ]),
    )
  })
})

describe('AppFunction MCP table grant', () => {
  const MCP_TABLE = 'arn:aws:dynamodb:eu-west-1:111111111111:table/shortlinks-example-com-mcp'
  const on = synth({ ...config, mcpEnabled: true })

  it('lets the app read and consume pending requests only', () => {
    const statements = Object.values(
      on.findResources('AWS::IAM::Policy') as Record<string, Resource>,
    ).flatMap((policy) => policy.Properties.PolicyDocument.Statement)
    const found = statements.filter((st) => JSON.stringify(st.Resource).includes('-mcp'))
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      Action: ['dynamodb:DeleteItem', 'dynamodb:GetItem'],
      Resource: MCP_TABLE,
      Condition: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['PENDING#*'] } },
    })
    expect(appFunction(on).Properties.Environment.Variables.MCP_TABLE_NAME).toBe(
      'shortlinks-example-com-mcp',
    )
  })

  it('adds nothing with MCP off', () => {
    expect(JSON.stringify(template.toJSON())).not.toContain('shortlinks-example-com-mcp')
    expect(appFunction(template).Properties.Environment.Variables.MCP_TABLE_NAME).toBeUndefined()
  })
})
