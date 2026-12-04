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
  it('creates the DNS-validated certificates', () => {
    template.resourceCountIs('AWS::CertificateManager::Certificate', 3)
    for (const DomainName of ['example.com', 'app.example.com', 'auth.example.com']) {
      template.hasResourceProperties('AWS::CertificateManager::Certificate', {
        DomainName,
        ValidationMethod: 'DNS',
        DomainValidationOptions: Match.arrayWith([
          Match.objectLike({ HostedZoneId: 'ZEXAMPLE0000000000000' }),
        ]),
      })
    }
    template.resourceCountIs('AWS::CertificateManager::Certificate', 3)
    const certs = template.findResources('AWS::CertificateManager::Certificate') as Record<
      string,
      { Properties: { DomainName: string } }
    >
    expect(Object.values(certs).map((c) => c.Properties.DomainName)).not.toContain(
      'admin.example.com',
    )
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

  it('creates the app web ACL with a per-IP rate limit and no scope-down', () => {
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

  it('takes the app rate limit from config', () => {
    const custom = new EdgeStack(testApp(), 'CustomEdge', {
      config: { ...config, limits: { ...config.limits, appWafRateLimitPer5Min: 500 } },
      env: { account: '111111111111', region: 'us-east-1' },
    })
    Template.fromStack(custom).hasResourceProperties('AWS::WAFv2::WebACL', {
      Name: 'shortlinks-example-com-admin-acl',
      Rules: [
        Match.objectLike({
          Statement: { RateBasedStatement: Match.objectLike({ Limit: 500 }) },
        }),
      ],
    })
  })

  describe('contact rate rule', () => {
    const recaptcha = {
      projectId: 'example-project',
      siteKey: 'abcdefghijklmnopqrstuvwxyz',
      minScore: 0.5,
      publishForm: true,
      wafRule: true,
    }
    const appAclRules = (c: typeof config): unknown[] => {
      const edge = new EdgeStack(testApp(), 'ContactEdge', {
        config: c,
        env: { account: '111111111111', region: 'us-east-1' },
      })
      const acls = Template.fromStack(edge).findResources('AWS::WAFv2::WebACL') as Record<
        string,
        { Properties: { Rules: unknown[] } }
      >
      return acls.AdminAcl?.Properties.Rules ?? []
    }
    const limits = { ...config.limits, contactRateLimitPer5Min: 12 }

    it('adds a POST-only rate rule on /api/contact when wafRule is on', () => {
      const rules = appAclRules({ ...config, recaptcha, limits })
      expect(rules).toHaveLength(2)
      expect(rules[1]).toMatchObject({
        Name: 'contact-rate-limit-per-ip',
        Priority: 1,
        Action: { Block: {} },
        Statement: {
          RateBasedStatement: {
            Limit: 12,
            AggregateKeyType: 'IP',
            EvaluationWindowSec: 300,
            ScopeDownStatement: {
              AndStatement: {
                Statements: [
                  {
                    ByteMatchStatement: {
                      FieldToMatch: { UriPath: {} },
                      PositionalConstraint: 'EXACTLY',
                      SearchString: '/api/contact',
                      TextTransformations: [{ Priority: 0, Type: 'NONE' }],
                    },
                  },
                  {
                    ByteMatchStatement: {
                      FieldToMatch: { Method: {} },
                      PositionalConstraint: 'EXACTLY',
                      SearchString: 'POST',
                      TextTransformations: [{ Priority: 0, Type: 'NONE' }],
                    },
                  },
                ],
              },
            },
          },
        },
      })
    })

    it('adds no rule when wafRule is off', () => {
      expect(
        appAclRules({ ...config, recaptcha: { ...recaptcha, wafRule: false }, limits }),
      ).toHaveLength(1)
    })

    it('adds no rule without recaptcha', () => {
      expect(appAclRules(config)).toHaveLength(1)
    })
  })

  it('uses no WAF rule groups', () => {
    const groups = template.findResources('AWS::WAFv2::RuleGroup') as Record<string, unknown>
    expect(Object.keys(groups)).toHaveLength(0)
  })

  it('keeps the web ACL logical id stable', () => {
    const acls = template.findResources('AWS::WAFv2::WebACL') as Record<string, unknown>
    expect(Object.keys(acls).sort()).toEqual(['AdminAcl', 'RedirectAcl'])
  })

  it('covers the bare domain and www on the site certificate', () => {
    const certs = template.findResources('AWS::CertificateManager::Certificate') as Record<
      string,
      { Properties: { DomainName: string; SubjectAlternativeNames?: string[] } }
    >
    const site = Object.entries(certs).filter(([id]) => id.startsWith('SiteCertificate'))
    expect(site).toHaveLength(1)
    expect(site[0]?.[1].Properties.DomainName).toBe('example.com')
    expect(site[0]?.[1].Properties.SubjectAlternativeNames).toEqual(['www.example.com'])
  })

  it('leaves www off the site certificate when the redirect is off', () => {
    const off = new EdgeStack(testApp(), 'Edge', {
      config: { ...config, redirectWww: false },
      env: { account: '111111111111', region: 'us-east-1' },
    })
    const certs = Template.fromStack(off).findResources('AWS::CertificateManager::Certificate', {
      Properties: { DomainName: 'example.com' },
    }) as Record<string, { Properties: { SubjectAlternativeNames?: string[] } }>
    expect(Object.values(certs).map((c) => c.Properties.SubjectAlternativeNames)).toEqual([
      undefined,
    ])
  })

  it('keeps certificate logical ids stable', () => {
    const certs = Object.keys(template.findResources('AWS::CertificateManager::Certificate'))
    expect(certs.filter((id) => id.startsWith('AdminCertificate'))).toHaveLength(0)
    for (const prefix of ['SiteCertificate', 'AppCertificate', 'AuthCertificate']) {
      expect(certs.filter((id) => id.startsWith(prefix))).toHaveLength(1)
    }
  })

  it('pins certificate domains whatever the app subdomain', () => {
    const custom = new EdgeStack(testApp(), 'Edge', {
      config: { ...config, subdomains: { app: 'manage', auth: 'auth' } },
      env: { account: '111111111111', region: 'us-east-1' },
    })
    const certs = Template.fromStack(custom).findResources(
      'AWS::CertificateManager::Certificate',
    ) as Record<string, { Properties: { DomainName: string } }>
    const domains = Object.fromEntries(
      Object.entries(certs).map(([id, cert]) => [
        id.replace(/[0-9A-F]{8}$/, ''),
        cert.Properties.DomainName,
      ]),
    )
    expect(domains).toEqual({
      SiteCertificate: 'example.com',
      AppCertificate: 'manage.example.com',
      AuthCertificate: 'auth.example.com',
    })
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
