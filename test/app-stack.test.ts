import { Template } from 'aws-cdk-lib/assertions'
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
  it('contains one budget and one table', () => {
    const template = synth()
    const budgets = template.findResources('AWS::Budgets::Budget') as Record<string, unknown>
    const tables = template.findResources('AWS::DynamoDB::Table') as Record<string, unknown>
    expect(Object.keys(budgets)).toHaveLength(1)
    expect(Object.keys(tables)).toHaveLength(1)
  })

  it('contains the access log stream and Glue table', () => {
    const template = synth()
    template.resourceCountIs('AWS::KinesisFirehose::DeliveryStream', 1)
    template.resourceCountIs('AWS::Glue::Table', 1)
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
