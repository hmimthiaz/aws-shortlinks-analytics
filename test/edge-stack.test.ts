import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { EdgeStack } from '../lib/edge-stack.js'
import { testApp } from './helpers/app.js'

const config = loadConfig('test/fixtures/deploy.json')
const stack = new EdgeStack(testApp(), 'Edge', {
  config,
  env: { account: '111111111111', region: 'us-east-1' },
})
const template = Template.fromStack(stack)

describe('EdgeStack', () => {
  it('creates one DNS-validated certificate', () => {
    template.resourceCountIs('AWS::CertificateManager::Certificate', 3)
    for (const DomainName of ['example.com', 'admin.example.com', 'auth.example.com']) {
      template.hasResourceProperties('AWS::CertificateManager::Certificate', {
        DomainName,
        ValidationMethod: 'DNS',
        DomainValidationOptions: [{ HostedZoneId: 'ZEXAMPLE0000000000000' }],
      })
    }
  })

  it('creates one CloudFront web ACL with a per-IP rate limit', () => {
    template.resourceCountIs('AWS::WAFv2::WebACL', 2)
    template.hasResourceProperties('AWS::WAFv2::WebACL', {
      Scope: 'CLOUDFRONT',
      Name: 'shortlinks-example-com-redirect-acl',
      DefaultAction: { Allow: {} },
      VisibilityConfig: { SampledRequestsEnabled: false },
      Rules: [
        {
          Name: 'rate-limit-per-ip',
          Action: { Block: {} },
          Statement: {
            RateBasedStatement: { Limit: 2000, AggregateKeyType: 'IP', EvaluationWindowSec: 300 },
          },
          VisibilityConfig: { SampledRequestsEnabled: false },
        },
      ],
    })
  })

  it('creates an admin web ACL with a per-IP rate limit and no scope-down', () => {
    template.hasResourceProperties('AWS::WAFv2::WebACL', {
      Name: 'shortlinks-example-com-admin-acl',
      Scope: 'CLOUDFRONT',
      DefaultAction: { Allow: {} },
      VisibilityConfig: { SampledRequestsEnabled: false },
      Rules: [
        {
          Name: 'admin-rate-limit-per-ip',
          Priority: 0,
          Action: { Block: {} },
          Statement: {
            RateBasedStatement: { Limit: 300, AggregateKeyType: 'IP', EvaluationWindowSec: 300 },
          },
          VisibilityConfig: Match.objectLike({ SampledRequestsEnabled: false }),
        },
      ],
    })
    const acls = template.findResources('AWS::WAFv2::WebACL') as Record<string, unknown>
    expect(JSON.stringify(acls.AdminAcl)).not.toContain('ScopeDownStatement')
  })

  it('uses no WAF rule groups', () => {
    const groups = template.findResources('AWS::WAFv2::RuleGroup') as Record<string, unknown>
    expect(Object.keys(groups)).toHaveLength(0)
  })

  it('keeps the web ACL logical id stable', () => {
    const acls = template.findResources('AWS::WAFv2::WebACL') as Record<string, unknown>
    expect(Object.keys(acls).sort()).toEqual(['AdminAcl', 'RedirectAcl'])
  })

  it('keeps certificate logical ids stable', () => {
    const certs = Object.keys(template.findResources('AWS::CertificateManager::Certificate'))
    for (const prefix of ['Certificate', 'AdminCertificate', 'AuthCertificate']) {
      expect(
        certs.filter(
          (id) => id.startsWith(prefix) && (prefix !== 'Certificate' || !/^(Admin|Auth)/.test(id)),
        ),
      ).toHaveLength(1)
    }
  })

  it('emails the admin through an edge alerts topic', () => {
    template.hasResourceProperties('AWS::SNS::Topic', {
      TopicName: 'shortlinks-example-com-edge-alerts',
    })
    template.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: 'ops@example.com',
    })
  })

  it('sends edge alerts to alertEmail when it is set', () => {
    const custom = { ...config, alertEmail: 'alerts@example.com' }
    const edge = new EdgeStack(testApp(), 'Edge', {
      config: custom,
      env: { account: '111111111111', region: 'us-east-1' },
    })
    Template.fromStack(edge).hasResourceProperties('AWS::SNS::Subscription', {
      Endpoint: 'alerts@example.com',
    })
  })

  it('alarms when the WAF blocks a flood', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'shortlinks-example-com-waf-blocked',
      Namespace: 'AWS/WAFV2',
      MetricName: 'BlockedRequests',
      Dimensions: Match.arrayWith([
        { Name: 'Rule', Value: 'ALL' },
        { Name: 'WebACL', Value: 'shortlinks-example-com-redirect-acl' },
      ]),
      Threshold: 1000,
      TreatMissingData: 'notBreaching',
      AlarmActions: Match.arrayEquals([Match.anyValue()]),
    })
    const alarms = template.findResources('AWS::CloudWatch::Alarm') as Record<
      string,
      { Properties: { Dimensions: unknown[] } }
    >
    expect(Object.values(alarms)[0]?.Properties.Dimensions).toHaveLength(2)
  })
})
