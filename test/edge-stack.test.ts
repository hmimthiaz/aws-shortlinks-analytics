import { Template } from 'aws-cdk-lib/assertions'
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
    template.resourceCountIs('AWS::CertificateManager::Certificate', 1)
    template.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: 'example.com',
      ValidationMethod: 'DNS',
      DomainValidationOptions: [{ HostedZoneId: 'ZEXAMPLE0000000000000' }],
    })
  })

  it('creates one CloudFront web ACL with a per-IP rate limit', () => {
    template.resourceCountIs('AWS::WAFv2::WebACL', 1)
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

  it('uses no WAF rule groups', () => {
    const groups = template.findResources('AWS::WAFv2::RuleGroup') as Record<string, unknown>
    expect(Object.keys(groups)).toHaveLength(0)
  })
})
