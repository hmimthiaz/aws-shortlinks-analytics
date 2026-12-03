import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { JobsFunction } from '../lib/jobs-function.js'
import { parseSettings, settingsFromConfig } from '../src/shared/settings.js'
import { testApp } from './helpers/app.js'

const FUNCTION_NAME = 'shortlinks-example-com-jobs'

const config = loadConfig('test/fixtures/deploy.json')
const stack = new cdk.Stack(testApp(), 'Test', {
  env: { account: '111111111111', region: 'eu-west-1' },
})
const linkTable = dynamodb.Table.fromTableName(stack, 'Links', 'shortlinks-example-com-data')
new JobsFunction(stack, 'Jobs', { config, linkTable })
const template = Template.fromStack(stack)

interface Statement {
  Action: string | string[]
  Resource: unknown
}

function jobsFunction() {
  const found = template.findResources('AWS::Lambda::Function', {
    Properties: { FunctionName: FUNCTION_NAME },
  }) as Record<string, { Properties: Record<string, unknown> }>
  return Object.values(found)[0]!
}

function statements(): Statement[] {
  return Object.values(
    template.findResources('AWS::IAM::Policy') as Record<
      string,
      { Properties: { PolicyDocument: { Statement: Statement[] } } }
    >,
  ).flatMap((p) => p.Properties.PolicyDocument.Statement)
}

const actionsOf = (s: Statement) => (Array.isArray(s.Action) ? s.Action : [s.Action])

describe('JobsFunction', () => {
  it('configures the function', () => {
    const { Properties } = jobsFunction()
    expect(Properties.FunctionName).toBe(FUNCTION_NAME)
    expect(Properties.Runtime).toBe('nodejs24.x')
    expect(Properties.Architectures).toEqual(['arm64'])
    expect(Properties.MemorySize).toBe(256)
    expect(Properties.Timeout).toBe(900)
  })

  it('passes only the table name and settings', () => {
    const env = (jobsFunction().Properties.Environment as { Variables: Record<string, string> })
      .Variables
    expect(Object.keys(env).sort()).toEqual(['SETTINGS', 'TABLE_NAME'])
    expect(env.TABLE_NAME).toBe('shortlinks-example-com-data')
    expect(parseSettings(env.SETTINGS!)).toEqual(
      settingsFromConfig(config, { app: `${config.subdomains.app}.${config.domain}` }),
    )
  })

  it('has a one month log group and no function URL', () => {
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: `/aws/lambda/${FUNCTION_NAME}`,
      RetentionInDays: 30,
    })
    template.resourceCountIs('AWS::Lambda::Url', 0)
  })

  it('grants logs and link table reads and updates only', () => {
    const all = statements()
    expect(new Set(all.flatMap(actionsOf))).toEqual(
      new Set([
        'logs:CreateLogStream',
        'logs:PutLogEvents',
        'dynamodb:GetItem',
        'dynamodb:Query',
        'dynamodb:Scan',
        'dynamodb:UpdateItem',
      ]),
    )
    const tableArn = stack.resolve(linkTable.tableArn) as unknown
    for (const s of all.filter((s) => actionsOf(s).some((a) => a.startsWith('dynamodb:')))) {
      expect(s.Resource).toEqual(tableArn)
      const json = JSON.stringify(s.Resource)
      expect(json).not.toContain('/index/')
      expect(json).not.toContain('-stats')
    }
  })
})
