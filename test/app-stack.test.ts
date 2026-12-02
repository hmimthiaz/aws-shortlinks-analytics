import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { AppStack } from '../lib/app-stack.js'
import { testApp } from './helpers/app.js'

const env = { account: '111111111111', region: 'eu-west-1' }

function synth(monthlyBudgetUsd?: number): Template {
  const config = loadConfig('test/fixtures/deploy.json')
  if (monthlyBudgetUsd !== undefined) {
    config.limits.monthlyBudgetUsd = monthlyBudgetUsd
  }
  const stack = new AppStack(testApp(), 'App', { env, config })
  return Template.fromStack(stack)
}

describe('AppStack', () => {
  it('contains only the budget', () => {
    const template = synth()
    const resources = template.findResources('AWS::Budgets::Budget') as Record<string, unknown>
    expect(Object.keys(resources)).toHaveLength(1)
    const all = (template.toJSON() as { Resources: Record<string, unknown> }).Resources
    expect(Object.keys(all)).toHaveLength(1)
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
})
