import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { buildApp } from '../lib/app.js'
import { TEST_BLOCKED_CODES, testApp } from './helpers/app.js'

const config = loadConfig('test/fixtures/deploy.json')
const template = Template.fromStack(buildApp(config, TEST_BLOCKED_CODES, testApp()).main)

type Resources = Record<string, { Properties: Record<string, unknown> }>

function onlyId(type: string, props?: Record<string, unknown>): string {
  const ids = Object.keys(template.findResources(type, props ? { Properties: props } : undefined))
  expect(ids).toHaveLength(1)
  return ids[0] ?? ''
}

function onlyProps(type: string): Record<string, unknown> {
  const found = Object.values(template.findResources(type) as Resources)
  expect(found).toHaveLength(1)
  return found[0]?.Properties ?? {}
}

const identityId = onlyId('AWS::SES::EmailIdentity')
const configSetId = onlyId('AWS::SES::ConfigurationSet')
const alertsId = onlyId('AWS::SNS::Topic', { TopicName: 'shortlinks-example-com-alerts' })

describe('MailIdentity', () => {
  it('creates the mail domain identity with 2048-bit Easy DKIM and the config set', () => {
    const identity = onlyProps('AWS::SES::EmailIdentity')
    expect(identity).toMatchObject({
      EmailIdentity: 'mail.example.com',
      DkimSigningAttributes: { NextSigningKeyLength: 'RSA_2048_BIT' },
      ConfigurationSetAttributes: { ConfigurationSetName: { Ref: configSetId } },
    })
    expect(identity).not.toHaveProperty('MailFromAttributes')
  })

  it('suppresses bounces and complaints in the config set', () => {
    template.hasResourceProperties('AWS::SES::ConfigurationSet', {
      Name: 'shortlinks-example-com-mail',
      SuppressionOptions: { SuppressedReasons: ['BOUNCE', 'COMPLAINT'] },
    })
  })

  it('publishes bounce, complaint and reject events to the default bus', () => {
    expect(onlyProps('AWS::SES::ConfigurationSetEventDestination').EventDestination).toEqual({
      Enabled: true,
      MatchingEventTypes: ['bounce', 'complaint', 'reject'],
      EventBridgeDestination: {
        EventBusArn: 'arn:aws:events:eu-west-1:111111111111:event-bus/default',
      },
    })
  })

  it('adds exactly three DKIM CNAME records named by the identity tokens', () => {
    const records = template.findResources('AWS::Route53::RecordSet', {
      Properties: { Type: 'CNAME' },
    }) as Resources
    const byName = Object.values(records).map((r) => r.Properties)
    expect(byName).toHaveLength(3)
    for (const n of [1, 2, 3]) {
      expect(byName).toContainEqual({
        HostedZoneId: config.hostedZoneId,
        Name: { 'Fn::GetAtt': [identityId, `DkimDNSTokenName${n}`] },
        Type: 'CNAME',
        ResourceRecords: [{ 'Fn::GetAtt': [identityId, `DkimDNSTokenValue${n}`] }],
        TTL: '1800',
      })
    }
  })

  it('adds no MX or TXT records', () => {
    for (const type of ['MX', 'TXT']) {
      template.resourcePropertiesCountIs('AWS::Route53::RecordSet', { Type: type }, 0)
    }
  })

  it.each([
    ['shortlinks-example-com-mail-bounces', 'Reputation.BounceRate', 0.04],
    ['shortlinks-example-com-mail-complaints', 'Reputation.ComplaintRate', 0.0008],
  ])('alarms %s on %s at %s', (alarmName, metricName, threshold) => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: alarmName,
      Namespace: 'AWS/SES',
      MetricName: metricName,
      Statistic: 'Maximum',
      Period: 3600,
      Threshold: threshold,
      EvaluationPeriods: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      TreatMissingData: 'notBreaching',
      AlarmActions: [{ Ref: alertsId }],
      Dimensions: Match.absent(),
    })
  })
})
