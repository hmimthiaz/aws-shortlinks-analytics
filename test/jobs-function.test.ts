import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import * as cognito from 'aws-cdk-lib/aws-cognito'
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
const statsTable = dynamodb.Table.fromTableName(stack, 'Stats', 'shortlinks-example-com-stats')
const userPool = cognito.UserPool.fromUserPoolId(stack, 'Pool', 'eu-west-1_TestPool')
new JobsFunction(stack, 'Jobs', { config, linkTable, statsTable, userPool })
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

  it('passes the table names, settings, pool id and admin sub', () => {
    const env = (jobsFunction().Properties.Environment as { Variables: Record<string, string> })
      .Variables
    expect(Object.keys(env).sort()).toEqual([
      'ADMIN_GOOGLE_SUB',
      'SETTINGS',
      'STATS_TABLE_NAME',
      'TABLE_NAME',
      'USER_POOL_ID',
    ])
    expect(env.TABLE_NAME).toBe('shortlinks-example-com-data')
    expect(env.STATS_TABLE_NAME).toBe('shortlinks-example-com-stats')
    expect(env.USER_POOL_ID).toBe('eu-west-1_TestPool')
    expect(env.ADMIN_GOOGLE_SUB).toBe(config.adminGoogleSub)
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

  it('grants logs, table access for cleanup and purge, and user pool cleanup only', () => {
    const all = statements()
    expect(new Set(all.flatMap(actionsOf))).toEqual(
      new Set([
        'logs:CreateLogStream',
        'logs:PutLogEvents',
        'dynamodb:GetItem',
        'dynamodb:Query',
        'dynamodb:Scan',
        'dynamodb:UpdateItem',
        'dynamodb:PutItem',
        'dynamodb:DeleteItem',
        'dynamodb:ConditionCheckItem',
        'dynamodb:BatchWriteItem',
        'cognito-idp:ListUsers',
        'cognito-idp:AdminDeleteUser',
      ]),
    )
    const tableArn = stack.resolve(linkTable.tableArn) as unknown
    const indexArn = stack.resolve(`${linkTable.tableArn}/index/gsi1`) as unknown
    const statsArn = stack.resolve(statsTable.tableArn) as unknown
    const dynamo = all.filter((s) => actionsOf(s).some((a) => a.startsWith('dynamodb:')))
    const on = (arn: unknown) =>
      dynamo.filter((s) => JSON.stringify(s.Resource) === JSON.stringify(arn)).flatMap(actionsOf)
    expect(
      dynamo.every((s) =>
        [tableArn, indexArn, statsArn].some(
          (arn) => JSON.stringify(s.Resource) === JSON.stringify(arn),
        ),
      ),
    ).toBe(true)
    expect(on(tableArn)).toContain('dynamodb:BatchWriteItem')
    expect(on(indexArn)).toEqual(['dynamodb:Query'])
    expect(on(statsArn).sort()).toEqual(['dynamodb:BatchWriteItem', 'dynamodb:Query'])
    const poolArn = stack.resolve(userPool.userPoolArn) as unknown
    const cognitoStatements = all.filter((s) =>
      actionsOf(s).some((a) => a.startsWith('cognito-idp:')),
    )
    expect(cognitoStatements).toHaveLength(1)
    expect(actionsOf(cognitoStatements[0]!).sort()).toEqual([
      'cognito-idp:AdminDeleteUser',
      'cognito-idp:ListUsers',
    ])
    expect(cognitoStatements[0]!.Resource).toEqual(poolArn)
  })
})
