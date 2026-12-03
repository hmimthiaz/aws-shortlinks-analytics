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

function synth(monthlyBudgetUsd?: number): Template {
  const config = loadConfig('test/fixtures/deploy.json')
  if (monthlyBudgetUsd !== undefined) {
    config.limits.monthlyBudgetUsd = monthlyBudgetUsd
  }
  const stack = appStack(config)
  return Template.fromStack(stack)
}

describe('AppStack', () => {
  it('contains the fetcher function', () => {
    synth().hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'shortlinks-example-com-fetcher',
    })
  })

  it('contains one budget and two tables', () => {
    const template = synth()
    const budgets = template.findResources('AWS::Budgets::Budget') as Record<string, unknown>
    const tables = template.findResources('AWS::DynamoDB::Table') as Record<string, unknown>
    expect(Object.keys(budgets)).toHaveLength(1)
    expect(Object.keys(tables)).toHaveLength(2)
  })

  it('contains the stats pipeline', () => {
    const template = synth()
    template.resourceCountIs('AWS::StepFunctions::StateMachine', 1)
    template.resourceCountIs('AWS::Athena::WorkGroup', 1)
    template.resourceCountIs('AWS::Scheduler::Schedule', 3)
    const tables = Object.entries(
      template.findResources('AWS::DynamoDB::Table') as Record<
        string,
        { Properties: { TableName: string } }
      >,
    )
    expect(tables[0]?.[1].Properties.TableName).toBe('shortlinks-example-com-data')
    expect(tables[1]?.[1].Properties.TableName).toBe('shortlinks-example-com-stats')
  })

  it('sends both stats alarms to the alerts topic', () => {
    const template = synth()
    const topics = template.findResources('AWS::SNS::Topic', {
      Properties: { TopicName: 'shortlinks-example-com-alerts' },
    })
    const topicId = Object.keys(topics)[0]
    for (const name of ['stats-failed', 'stats-stalled']) {
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: `shortlinks-example-com-${name}`,
        AlarmActions: [{ Ref: topicId }],
      })
    }
  })

  it('lets the stats write role only check and stamp links', () => {
    const template = synth()
    const tables = template.findResources('AWS::DynamoDB::Table') as Record<
      string,
      { Properties: { TableName: string } }
    >
    const idOf = (name: string) =>
      Object.keys(tables).find((id) => tables[id]?.Properties.TableName === name) as string
    const linkId = idOf('shortlinks-example-com-data')
    const statsId = idOf('shortlinks-example-com-stats')
    const fns = template.findResources('AWS::Lambda::Function', {
      Properties: { FunctionName: 'shortlinks-example-com-stats-write' },
    }) as Record<string, { Properties: { Role: { 'Fn::GetAtt': string[] } } }>
    const roleId = Object.values(fns)[0]?.Properties.Role['Fn::GetAtt'][0]
    const statements = Object.values(
      template.findResources('AWS::IAM::Policy') as Record<
        string,
        { Properties: { Roles: Array<{ Ref: string }>; PolicyDocument: unknown } }
      >,
    )
      .filter((p) => p.Properties.Roles.some((r) => r.Ref === roleId))
      .flatMap(
        (p) =>
          (p.Properties.PolicyDocument as { Statement: Array<{ Action: string | string[] }> })
            .Statement,
      )
    const actionsOf = (st: { Action: string | string[] }) =>
      new Set(([] as string[]).concat(st.Action))
    const linkStatements = statements.filter((st) => JSON.stringify(st).includes(linkId))
    expect(linkStatements.length).toBeGreaterThan(0)
    for (const st of linkStatements) {
      expect(actionsOf(st)).toEqual(new Set(['dynamodb:ConditionCheckItem', 'dynamodb:UpdateItem']))
    }
    expect(
      statements.some(
        (st) =>
          JSON.stringify(st).includes(statsId) &&
          JSON.stringify([...actionsOf(st)]) === JSON.stringify(['dynamodb:PutItem']),
      ),
    ).toBe(true)
  })

  it('contains the redirect and app access log streams and one Glue table', () => {
    const template = synth()
    template.resourceCountIs('AWS::KinesisFirehose::DeliveryStream', 2)
    template.resourceCountIs('AWS::Glue::Table', 1)
  })

  it('keeps app access logs out of the table the click stats read', () => {
    const template = synth()
    type Stream = {
      Properties: {
        DeliveryStreamName: string
        ExtendedS3DestinationConfiguration: { Prefix: string; ErrorOutputPrefix: string }
      }
    }
    const streams = Object.values(
      template.findResources('AWS::KinesisFirehose::DeliveryStream'),
    ) as Stream[]
    const prefixOf = (name: string) =>
      streams.find((s) => s.Properties.DeliveryStreamName === name)!.Properties
        .ExtendedS3DestinationConfiguration
    const redirect = prefixOf('shortlinks-example-com-access-logs')
    const app = prefixOf('shortlinks-example-com-app-logs')
    expect(redirect.Prefix.startsWith('access/')).toBe(true)
    expect(app.Prefix.startsWith('app-access/')).toBe(true)
    expect(app.ErrorOutputPrefix.startsWith('app-errors/')).toBe(true)

    const [table] = Object.values(template.findResources('AWS::Glue::Table')) as {
      Properties: {
        TableInput: {
          StorageDescriptor: { Location: unknown }
          Parameters: Record<string, unknown>
        }
      }
    }[]
    const input = table!.Properties.TableInput
    const location = JSON.stringify(input.StorageDescriptor.Location)
    const template_ = JSON.stringify(input.Parameters['storage.location.template'])
    for (const text of [location, template_]) {
      expect(text).toContain('/access/')
      expect(text).not.toContain('app-access')
    }

    const machinePolicies = Object.entries(template.findResources('AWS::IAM::Policy')).filter(
      ([id]) => id.startsWith('StatsStateMachineRole'),
    )
    const reads = JSON.stringify(machinePolicies)
    expect(reads).toContain('/access/*')
    expect(reads).not.toContain('app-access')
  })

  it('encrypts both access log streams with an AWS-owned key', () => {
    const streams = Object.values(
      synth().findResources('AWS::KinesisFirehose::DeliveryStream'),
    ) as { Properties: Record<string, unknown> }[]
    expect(streams).toHaveLength(2)
    for (const stream of streams) {
      expect(stream.Properties.DeliveryStreamEncryptionConfigurationInput).toEqual({
        KeyType: 'AWS_OWNED_CMK',
      })
    }
  })

  it('requires TLS to publish to the alerts topic', () => {
    const template = synth()
    const policies = Object.values(template.findResources('AWS::SNS::TopicPolicy'))
    expect(JSON.stringify(policies)).toContain('"aws:SecureTransport":"false"')
  })

  it('adds the owner index gsi1 and nothing else to the data table', () => {
    const tables = synth().findResources('AWS::DynamoDB::Table') as Record<
      string,
      { Properties: Record<string, unknown> }
    >
    const byName = (name: string) =>
      Object.values(tables).find((t) => t.Properties.TableName === name)
    const data = byName('shortlinks-example-com-data')
    expect(data?.Properties.GlobalSecondaryIndexes).toEqual([
      {
        IndexName: 'gsi1',
        KeySchema: [
          { AttributeName: 'gsi1pk', KeyType: 'HASH' },
          { AttributeName: 'gsi1sk', KeyType: 'RANGE' },
        ],
        Projection: { ProjectionType: 'ALL' },
      },
    ])
    expect(data?.Properties.AttributeDefinitions).toEqual([
      { AttributeName: 'pk', AttributeType: 'S' },
      { AttributeName: 'sk', AttributeType: 'S' },
      { AttributeName: 'gsi1pk', AttributeType: 'S' },
      { AttributeName: 'gsi1sk', AttributeType: 'S' },
    ])
    expect(
      byName('shortlinks-example-com-stats')?.Properties.GlobalSecondaryIndexes,
    ).toBeUndefined()
  })

  it('defines the single-table data store', () => {
    const template = synth()
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'shortlinks-example-com-data',
      KeySchema: [
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ],
      BillingMode: 'PAY_PER_REQUEST',
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
    })
    const tables = template.findResources('AWS::DynamoDB::Table') as Record<string, unknown>
    const table = Object.values(tables)[0] as {
      DeletionPolicy: string
      UpdateReplacePolicy: string
      Properties: { DeletionProtectionEnabled?: boolean }
    }
    expect(table.DeletionPolicy).toBe('RetainExceptOnCreate')
    expect(table.UpdateReplacePolicy).toBe('Retain')
    expect(table.Properties.DeletionProtectionEnabled).not.toBe(true)
    const stats = Object.values(tables).find(
      (t) =>
        (t as { Properties: { TableName: string } }).Properties.TableName ===
        'shortlinks-example-com-stats',
    ) as { Properties: { TimeToLiveSpecification?: unknown } }
    expect(stats.Properties.TimeToLiveSpecification).toBeUndefined()
  })

  it('defines the monthly cost budget', () => {
    synth().hasResourceProperties('AWS::Budgets::Budget', {
      Budget: {
        BudgetName: 'shortlinks-example-com-monthly',
        BudgetType: 'COST',
        TimeUnit: 'MONTHLY',
        BudgetLimit: { Amount: 30, Unit: 'USD' },
      },
    })
  })

  it('notifies by email at 80 percent actual and 100 percent forecast', () => {
    const subscribers = [{ SubscriptionType: 'EMAIL', Address: 'ops@example.com' }]
    synth().hasResourceProperties('AWS::Budgets::Budget', {
      NotificationsWithSubscribers: [
        {
          Notification: {
            NotificationType: 'ACTUAL',
            ComparisonOperator: 'GREATER_THAN',
            Threshold: 80,
            ThresholdType: 'PERCENTAGE',
          },
          Subscribers: subscribers,
        },
        {
          Notification: {
            NotificationType: 'FORECASTED',
            ComparisonOperator: 'GREATER_THAN',
            Threshold: 100,
            ThresholdType: 'PERCENTAGE',
          },
          Subscribers: subscribers,
        },
      ],
    })
  })

  it('sends alerts and the budget to alertEmail when it is set', () => {
    const config = loadConfig('test/fixtures/deploy.json')
    config.alertEmail = 'alerts@example.com'
    const template = Template.fromStack(appStack(config))
    template.hasResourceProperties('AWS::SNS::Subscription', { Endpoint: 'alerts@example.com' })
    template.hasResourceProperties('AWS::Budgets::Budget', {
      NotificationsWithSubscribers: Match.arrayWith([
        Match.objectLike({
          Subscribers: [{ SubscriptionType: 'EMAIL', Address: 'alerts@example.com' }],
        }),
      ]),
    })
  })

  it('uses the configured monthly limit', () => {
    synth(55).hasResourceProperties('AWS::Budgets::Budget', {
      Budget: { BudgetLimit: { Amount: 55 } },
    })
  })

  it('emails the admin through an alerts topic', () => {
    const template = synth()
    template.hasResourceProperties('AWS::SNS::Topic', {
      TopicName: 'shortlinks-example-com-alerts',
    })
    template.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: 'ops@example.com',
    })
  })

  it('alarms on redirect Lambda throttles', () => {
    synth().hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'shortlinks-example-com-throttles',
      Namespace: 'AWS/Lambda',
      MetricName: 'Throttles',
      Threshold: 10,
    })
  })
})
