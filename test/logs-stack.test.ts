import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { accessLogRecordFields, EXCLUDED_LOG_FIELDS } from '../lib/access-log-fields.js'
import { LogsStack } from '../lib/logs-stack.js'
import { testApp } from './helpers/app.js'

const streamArn =
  'arn:aws:firehose:eu-west-1:111111111111:deliverystream/shortlinks-example-com-access-logs'
const config = loadConfig('test/fixtures/deploy.json')
const stack = new LogsStack(testApp(), 'Logs', {
  config,
  env: { account: '111111111111', region: 'us-east-1' },
  distributionId: 'E2EXAMPLE',
  deliveryStreamArn: streamArn,
})
const template = Template.fromStack(stack)

interface Resource {
  Type: string
  Properties: Record<string, unknown>
  DependsOn?: string[]
}

function only(type: string): [string, Resource] {
  const found = Object.entries(template.findResources(type)) as [string, Resource][]
  expect(found).toHaveLength(1)
  return found[0] as [string, Resource]
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

function principalServices(document: unknown): unknown[] {
  const statements = (document as { Statement?: { Principal?: { Service?: unknown } }[] }).Statement
  return (statements ?? []).flatMap((statement) => [statement.Principal?.Service ?? []].flat())
}

describe('LogsStack', () => {
  it('creates a one-day log group', () => {
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/aws/vendedlogs/shortlinks-example-com/redirect-access',
      RetentionInDays: 1,
    })
  })

  it('grants the delivery service write access to the log group', () => {
    const [, policy] = only('AWS::Logs::ResourcePolicy')
    const doc = asText(policy.Properties.PolicyDocument)
    expect(doc).toContain('delivery.logs.amazonaws.com')
    expect(doc).toContain('logs:CreateLogStream')
    expect(doc).toContain('logs:PutLogEvents')
  })

  it('sources access logs from the distribution', () => {
    const [, source] = only('AWS::Logs::DeliverySource')
    expect(source.Properties.Name).toBe('shortlinks-example-com-log-src')
    expect(source.Properties.LogType).toBe('ACCESS_LOGS')
    expect(JSON.stringify(source.Properties.ResourceArn)).toContain(
      'cloudfront::111111111111:distribution/E2EXAMPLE',
    )
  })

  it('delivers to the log group as json after the group exists', () => {
    const [, dest] = only('AWS::Logs::DeliveryDestination')
    const [groupId] = only('AWS::Logs::LogGroup')
    expect(dest.Properties.Name).toBe('shortlinks-example-com-log-dst')
    expect(dest.Properties.OutputFormat).toBe('json')
    expect(dest.Properties.DestinationResourceArn).toBe(
      'arn:aws:logs:us-east-1:111111111111:log-group:/aws/vendedlogs/shortlinks-example-com/redirect-access',
    )
    expect(dest.DependsOn).toContain(groupId)
  })

  it('delivers exactly the allowed fields after its prerequisites', () => {
    const [, delivery] = only('AWS::Logs::Delivery')
    const [sourceId] = only('AWS::Logs::DeliverySource')
    const [policyId] = only('AWS::Logs::ResourcePolicy')
    const [filterId] = only('AWS::Logs::SubscriptionFilter')
    expect(delivery.Properties.DeliverySourceName).toBe('shortlinks-example-com-log-src')
    expect(delivery.Properties.RecordFields).toEqual(accessLogRecordFields())
    const fields = delivery.Properties.RecordFields as string[]
    for (const excluded of EXCLUDED_LOG_FIELDS) expect(fields).not.toContain(excluded)
    expect(delivery.DependsOn).toEqual(expect.arrayContaining([sourceId, policyId, filterId]))
  })

  it('subscribes the log group to the Firehose stream', () => {
    const [, filter] = only('AWS::Logs::SubscriptionFilter')
    expect(filter.Properties.FilterName).toBe('shortlinks-example-com-to-firehose')
    expect(filter.Properties.FilterPattern).toBe('')
    expect(filter.Properties.DestinationArn).toBe(streamArn)
    expect(filter.Properties.RoleArn).toBeDefined()
  })

  it('creates a role CloudWatch Logs assumes to write to the stream', () => {
    const roles = Object.entries(template.findResources('AWS::IAM::Role')) as [string, Resource][]
    const policies = Object.values(template.findResources('AWS::IAM::Policy')) as Resource[]
    const match = roles.some(([roleId, role]) => {
      if (
        !principalServices(role.Properties.AssumeRolePolicyDocument).some(
          (service) => service === 'logs.amazonaws.com',
        )
      ) {
        return false
      }
      return policies.some((policy) => {
        const text = JSON.stringify(policy.Properties)
        return (
          text.includes(`"Ref":"${roleId}"`) &&
          /firehose:PutRecord(Batch)?/.test(text) &&
          text.includes(streamArn)
        )
      })
    })
    expect(match).toBe(true)
  })
})
