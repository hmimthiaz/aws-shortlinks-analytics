import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { accessLogRecordFields, EXCLUDED_LOG_FIELDS } from '../lib/access-log-fields.js'
import { LogsStack } from '../lib/logs-stack.js'
import { testApp } from './helpers/app.js'

const streamArn =
  'arn:aws:firehose:eu-west-1:111111111111:deliverystream/shortlinks-example-com-access-logs'
const appStreamArn =
  'arn:aws:firehose:eu-west-1:111111111111:deliverystream/shortlinks-example-com-app-logs'
const config = loadConfig('test/fixtures/deploy.json')
const stack = new LogsStack(testApp(), 'Logs', {
  config,
  env: { account: '111111111111', region: 'us-east-1' },
  distributionId: 'E2EXAMPLE',
  deliveryStreamArn: streamArn,
  appDistributionId: 'E3APPEXAMPLE',
  appDeliveryStreamArn: appStreamArn,
})
const template = Template.fromStack(stack)

interface Resource {
  Type: string
  Properties: Record<string, unknown>
  DependsOn?: string[]
}

interface Delivery {
  name: string
  ids: {
    group: string
    policy: string
    source: string
    destination: string
    delivery: string
    filter: string
  }
  logGroup: string
  source: string
  destination: string
  filter: string
  distributionId: string
  streamArn: string
}

const DELIVERIES: Delivery[] = [
  {
    name: 'redirect',
    ids: {
      group: 'AccessLogs',
      policy: 'AccessLogsPolicyResourcePolicy',
      source: 'DeliverySource',
      destination: 'DeliveryDestination',
      delivery: 'Delivery',
      filter: 'ToFirehose',
    },
    logGroup: '/aws/vendedlogs/shortlinks-example-com/redirect-access',
    source: 'shortlinks-example-com-log-src',
    destination: 'shortlinks-example-com-log-dst',
    filter: 'shortlinks-example-com-to-firehose',
    distributionId: 'E2EXAMPLE',
    streamArn,
  },
  {
    name: 'app',
    ids: {
      group: 'AppAccessLogs',
      policy: 'AppAccessLogsPolicyResourcePolicy',
      source: 'AppDeliverySource',
      destination: 'AppDeliveryDestination',
      delivery: 'AppDelivery',
      filter: 'AppToFirehose',
    },
    logGroup: '/aws/vendedlogs/shortlinks-example-com/app-access',
    source: 'shortlinks-example-com-app-src',
    destination: 'shortlinks-example-com-app-dst',
    filter: 'shortlinks-example-com-app-firehose',
    distributionId: 'E3APPEXAMPLE',
    streamArn: appStreamArn,
  },
]

function only(type: string, id: string): [string, Resource] {
  const found = (Object.entries(template.findResources(type)) as [string, Resource][]).filter(
    ([logicalId]) =>
      logicalId === id ||
      (logicalId.startsWith(id) && /^[0-9A-F]{8}$/.test(logicalId.slice(id.length))),
  )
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
  it('delivers the redirect and the app distributions only', () => {
    template.resourceCountIs('AWS::Logs::DeliverySource', 2)
    template.resourceCountIs('AWS::Logs::Delivery', 2)
  })

  describe.each(DELIVERIES)('$name access logs', (d) => {
    it('creates a one-day log group', () => {
      const [, group] = only('AWS::Logs::LogGroup', d.ids.group)
      expect(group.Properties.LogGroupName).toBe(d.logGroup)
      expect(group.Properties.RetentionInDays).toBe(1)
    })

    it('grants the delivery service write access to the log group', () => {
      const [, policy] = only('AWS::Logs::ResourcePolicy', d.ids.policy)
      const doc = asText(policy.Properties.PolicyDocument)
      expect(doc).toContain('delivery.logs.amazonaws.com')
      expect(doc).toContain('logs:CreateLogStream')
      expect(doc).toContain('logs:PutLogEvents')
    })

    it('sources access logs from the distribution', () => {
      const [, source] = only('AWS::Logs::DeliverySource', d.ids.source)
      expect(source.Properties.Name).toBe(d.source)
      expect(source.Properties.LogType).toBe('ACCESS_LOGS')
      expect(JSON.stringify(source.Properties.ResourceArn)).toContain(
        `cloudfront::111111111111:distribution/${d.distributionId}`,
      )
    })

    it('delivers to the log group as json after the group exists', () => {
      const [, dest] = only('AWS::Logs::DeliveryDestination', d.ids.destination)
      const [groupId] = only('AWS::Logs::LogGroup', d.ids.group)
      expect(dest.Properties.Name).toBe(d.destination)
      expect(dest.Properties.OutputFormat).toBe('json')
      expect(dest.Properties.DestinationResourceArn).toBe(
        `arn:aws:logs:us-east-1:111111111111:log-group:${d.logGroup}`,
      )
      expect(dest.DependsOn).toContain(groupId)
    })

    it('delivers exactly the allowed fields after its prerequisites', () => {
      const [, delivery] = only('AWS::Logs::Delivery', d.ids.delivery)
      const [sourceId] = only('AWS::Logs::DeliverySource', d.ids.source)
      const [policyId] = only('AWS::Logs::ResourcePolicy', d.ids.policy)
      const [filterId] = only('AWS::Logs::SubscriptionFilter', d.ids.filter)
      expect(delivery.Properties.DeliverySourceName).toBe(d.source)
      expect(delivery.Properties.RecordFields).toEqual(accessLogRecordFields())
      const fields = delivery.Properties.RecordFields as string[]
      for (const excluded of EXCLUDED_LOG_FIELDS) expect(fields).not.toContain(excluded)
      expect(delivery.DependsOn).toEqual(expect.arrayContaining([sourceId, policyId, filterId]))
    })

    it('subscribes the log group to its own Firehose stream', () => {
      const [, filter] = only('AWS::Logs::SubscriptionFilter', d.ids.filter)
      expect(filter.Properties.FilterName).toBe(d.filter)
      expect(filter.Properties.FilterPattern).toBe('')
      expect(filter.Properties.DestinationArn).toBe(d.streamArn)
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
            text.includes(d.streamArn)
          )
        })
      })
      expect(match).toBe(true)
    })
  })
})
