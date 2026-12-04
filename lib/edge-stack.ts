import * as cdk from 'aws-cdk-lib'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as sns from 'aws-cdk-lib/aws-sns'
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions'
import * as wafv2 from 'aws-cdk-lib/aws-wafv2'
import type { Construct } from 'constructs'
import { alertEmail, type DeployConfig } from '../config/schema.js'
import { siteHosts, siteNames } from './naming.js'

const WAF_BLOCKED_THRESHOLD = 1000
// WAF publishes web ACL metrics under this metric name, not the ACL's name.
const REDIRECT_ACL_METRIC = 'redirect-acl'

export interface EdgeStackProps extends cdk.StackProps {
  config: DeployConfig
}

export class EdgeStack extends cdk.Stack {
  readonly certificate: acm.ICertificate
  readonly webAclArn: string
  readonly appCertificate: acm.ICertificate
  readonly authCertificate: acm.ICertificate
  readonly appWebAclArn: string

  constructor(scope: Construct, id: string, props: EdgeStackProps) {
    super(scope, id, { ...props, crossRegionReferences: true })
    const { config } = props

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.domain,
    })

    this.certificate = new acm.Certificate(this, 'SiteCertificate', {
      domainName: config.domain,
      ...(config.redirectWww ? { subjectAlternativeNames: [`www.${config.domain}`] } : {}),
      validation: acm.CertificateValidation.fromDns(zone),
    })

    const acl = new wafv2.CfnWebACL(this, 'RedirectAcl', {
      name: siteNames(config.stackSlug).webAcl,
      scope: 'CLOUDFRONT',
      defaultAction: { allow: {} },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: REDIRECT_ACL_METRIC,
        sampledRequestsEnabled: false,
      },
      rules: [
        {
          name: 'rate-limit-per-ip',
          priority: 0,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: config.limits.wafRateLimitPer5Min,
              aggregateKeyType: 'IP',
              evaluationWindowSec: 300,
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'rate-limit-per-ip',
            sampledRequestsEnabled: false,
          },
        },
      ],
    })
    this.webAclArn = acl.attrArn

    const names = siteNames(config.stackSlug)
    const hosts = siteHosts(config.domain, config.subdomains)

    this.appCertificate = new acm.Certificate(this, 'AppCertificate', {
      domainName: hosts.app,
      validation: acm.CertificateValidation.fromDns(zone),
    })
    this.authCertificate = new acm.Certificate(this, 'AuthCertificate', {
      domainName: hosts.auth,
      validation: acm.CertificateValidation.fromDns(zone),
    })

    const appAcl = new wafv2.CfnWebACL(this, 'AdminAcl', {
      name: names.appAcl,
      scope: 'CLOUDFRONT',
      defaultAction: { allow: {} },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: 'admin-acl',
        sampledRequestsEnabled: false,
      },
      rules: [
        {
          name: 'admin-rate-limit-per-ip',
          priority: 0,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: config.limits.appWafRateLimitPer5Min,
              aggregateKeyType: 'IP',
              evaluationWindowSec: 300,
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'admin-rate-limit-per-ip',
            sampledRequestsEnabled: false,
          },
        },
        ...(config.recaptcha?.wafRule
          ? [
              {
                name: 'contact-rate-limit-per-ip',
                priority: 1,
                action: { block: {} },
                statement: {
                  rateBasedStatement: {
                    limit: config.limits.contactRateLimitPer5Min,
                    aggregateKeyType: 'IP',
                    evaluationWindowSec: 300,
                    scopeDownStatement: {
                      andStatement: {
                        statements: [
                          {
                            byteMatchStatement: {
                              fieldToMatch: { uriPath: {} },
                              positionalConstraint: 'EXACTLY',
                              searchString: '/api/contact',
                              textTransformations: [{ priority: 0, type: 'NONE' }],
                            },
                          },
                          {
                            byteMatchStatement: {
                              fieldToMatch: { method: {} },
                              positionalConstraint: 'EXACTLY',
                              searchString: 'POST',
                              textTransformations: [{ priority: 0, type: 'NONE' }],
                            },
                          },
                        ],
                      },
                    },
                  },
                },
                visibilityConfig: {
                  cloudWatchMetricsEnabled: true,
                  metricName: 'contact-rate-limit-per-ip',
                  sampledRequestsEnabled: false,
                },
              },
            ]
          : []),
      ],
    })
    this.appWebAclArn = appAcl.attrArn

    const topic = new sns.Topic(this, 'EdgeAlerts', {
      topicName: names.edgeAlertsTopic,
      enforceSSL: true,
    })
    topic.addSubscription(new subs.EmailSubscription(alertEmail(config)))
    new cloudwatch.Alarm(this, 'WafBlockedAlarm', {
      alarmName: names.wafBlockedAlarm,
      metric: new cloudwatch.Metric({
        namespace: 'AWS/WAFV2',
        metricName: 'BlockedRequests',
        dimensionsMap: { WebACL: REDIRECT_ACL_METRIC, Rule: 'ALL' },
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: WAF_BLOCKED_THRESHOLD,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new actions.SnsAction(topic))
  }
}
