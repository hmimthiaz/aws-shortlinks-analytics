import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as sns from 'aws-cdk-lib/aws-sns'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { AppSiteStack } from '../lib/app-site-stack.js'
import { AppStack } from '../lib/app-stack.js'
import { EdgeStack } from '../lib/edge-stack.js'
import { RecheckJob } from '../lib/recheck-job.js'
import { testApp, testBlockedCodesFile } from './helpers/app.js'

const FUNCTION_NAME = 'shortlinks-example-com-recheck'

const config = loadConfig('test/fixtures/deploy.json')

const SES_RESOURCES = [
  'arn:aws:ses:eu-west-1:111111111111:configuration-set/shortlinks-example-com-mail',
  'arn:aws:ses:eu-west-1:111111111111:identity/mail.example.com',
]
const stack = new cdk.Stack(testApp(), 'Test', {
  env: { account: '111111111111', region: 'eu-west-1' },
})
const table = dynamodb.Table.fromTableName(stack, 'Links', 'shortlinks-example-com-data')
const fetcher = lambda.Function.fromFunctionName(stack, 'Fetcher', 'shortlinks-example-com-fetcher')
const alerts = new sns.Topic(stack, 'Alerts')
const job = new RecheckJob(stack, 'Recheck', { config, table, fetcher, alerts })
const template = Template.fromStack(stack)

interface Statement {
  Action: string | string[]
  Resource: unknown
}

interface Policy {
  Properties: { PolicyDocument: { Statement: Statement[] }; Roles: unknown[] }
}

const actionsOf = (s: Statement) => (Array.isArray(s.Action) ? s.Action : [s.Action])

function policies(): Policy[] {
  return Object.values(template.findResources('AWS::IAM::Policy') as Record<string, Policy>)
}

function statementsFor(role: unknown): Statement[] {
  return policies()
    .filter((p) => JSON.stringify(p.Properties.Roles).includes(JSON.stringify(role)))
    .flatMap((p) => p.Properties.PolicyDocument.Statement)
}

const fnRoleRef = stack.resolve(job.role.roleName) as unknown

describe('RecheckJob', () => {
  it('configures the function', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: FUNCTION_NAME,
      Timeout: 900,
      MemorySize: 256,
    })
  })

  it('schedules the nightly run at 02:45 local time', () => {
    const schedules = Object.values(
      template.findResources('AWS::Scheduler::Schedule') as Record<
        string,
        { Properties: Record<string, unknown> & { Target: Record<string, unknown> } }
      >,
    )
    expect(schedules).toHaveLength(1)
    const { Properties } = schedules[0]!
    expect(Properties.Name).toBe(FUNCTION_NAME)
    expect(Properties.ScheduleExpression).toBe('cron(45 2 * * ? *)')
    expect(Properties.ScheduleExpressionTimezone).toBe('Asia/Dubai')
    expect(Properties.Target.Input).toBe('{}')
    expect(Properties.Target.RetryPolicy).toEqual({
      MaximumEventAgeInSeconds: 3600,
      MaximumRetryAttempts: 3,
    })
  })

  it('lets the scheduler role invoke only the re-check function', () => {
    const others = policies().filter(
      (p) => !JSON.stringify(p.Properties.Roles).includes(JSON.stringify(fnRoleRef)),
    )
    const statements = others.flatMap((p) => p.Properties.PolicyDocument.Statement)
    expect(statements).toHaveLength(1)
    expect(actionsOf(statements[0]!)).toEqual(['lambda:InvokeFunction'])
    const fnArn = stack.resolve(job.fn.functionArn) as unknown
    const resources = [statements[0]!.Resource].flat()
    expect(resources[0]).toEqual(fnArn)
    for (const resource of resources) {
      expect(JSON.stringify(resource)).toContain(JSON.stringify(fnArn).slice(1, -1))
    }
  })

  it('alarms on function errors to the alerts topic', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'shortlinks-example-com-recheck-failed',
      MetricName: 'Errors',
      Statistic: 'Sum',
      Period: 300,
      Threshold: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      TreatMissingData: 'notBreaching',
      AlarmActions: [stack.resolve(alerts.topicArn)],
    })
  })

  it('grants exactly logs, the table, the fetcher and the Web Risk secret', () => {
    const all = statementsFor(fnRoleRef)
    expect(new Set(all.flatMap(actionsOf))).toEqual(
      new Set([
        'logs:CreateLogStream',
        'logs:PutLogEvents',
        'dynamodb:GetItem',
        'dynamodb:Query',
        'dynamodb:Scan',
        'dynamodb:UpdateItem',
        'lambda:InvokeFunction',
        'secretsmanager:GetSecretValue',
        'ses:SendEmail',
      ]),
    )
    const tableArn = stack.resolve(table.tableArn) as unknown
    for (const s of all.filter((s) => actionsOf(s).some((a) => a.startsWith('dynamodb:')))) {
      expect(s.Resource).toEqual(tableArn)
    }
    const invoke = all.find((s) => actionsOf(s).includes('lambda:InvokeFunction'))
    expect(invoke?.Resource).toEqual(stack.resolve(fetcher.functionArn))
    const secret = all.find((s) => actionsOf(s).includes('secretsmanager:GetSecretValue'))
    expect(JSON.stringify(secret?.Resource)).toContain(
      ':secret:shortlinks-example-com/web-risk-??????',
    )
  })

  it('passes the mail configuration set and alert address', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: FUNCTION_NAME,
      Environment: {
        Variables: Match.objectLike({
          MAIL_CONFIG_SET: 'shortlinks-example-com-mail',
          ALERT_EMAIL: 'ops@example.com',
        }),
      },
    })
  })

  it('grants ses:SendEmail on the mail identity and configuration set only', () => {
    const ses = statementsFor(fnRoleRef).filter((s) =>
      actionsOf(s).some((a) => a.startsWith('ses:')),
    )
    expect(ses).toHaveLength(1)
    expect(ses[0]!.Action).toBe('ses:SendEmail')
    expect(ses[0]!.Resource).toEqual(SES_RESOURCES)
  })
})

describe('SES grants across the App and Admin stacks', () => {
  const app = testApp()
  const env = { account: '111111111111', region: 'eu-west-1' }
  const edge = new EdgeStack(app, 'Edge', {
    config,
    env: { account: env.account, region: 'us-east-1' },
  })
  const appStack = new AppStack(app, 'App', {
    env,
    config,
    certificate: edge.certificate,
    webAclArn: edge.webAclArn,
  })
  const adminStack = new AppSiteStack(app, 'Admin', {
    config,
    env,
    appCertificate: edge.appCertificate,
    authCertificate: edge.authCertificate,
    webAclArn: edge.appWebAclArn,
    blockedCodesFile: testBlockedCodesFile(),
  })
  const appTemplate = Template.fromStack(appStack)
  const policiesOf = (t: Template) =>
    Object.values(t.findResources('AWS::IAM::Policy') as Record<string, Policy>)

  it('never grants ses:* or an SES action on every resource', () => {
    const all = [...policiesOf(appTemplate), ...policiesOf(Template.fromStack(adminStack))]
    for (const s of all.flatMap((p) => p.Properties.PolicyDocument.Statement)) {
      const ses = actionsOf(s).filter((a) => a.startsWith('ses:'))
      expect(ses).not.toContain('ses:*')
      if (ses.length > 0) expect(JSON.stringify(s.Resource)).not.toContain('"*"')
    }
  })

  it('gives the redirect and fetcher roles no SES action', () => {
    for (const role of [appStack.redirect.fn.role!, appStack.fetcher.role]) {
      const ref = appStack.resolve(role.roleName) as unknown
      const actions = policiesOf(appTemplate)
        .filter((p) => JSON.stringify(p.Properties.Roles).includes(JSON.stringify(ref)))
        .flatMap((p) => p.Properties.PolicyDocument.Statement)
        .flatMap(actionsOf)
      expect(actions.length).toBeGreaterThan(0)
      expect(actions.some((a) => a.startsWith('ses:'))).toBe(false)
    }
  })
})
