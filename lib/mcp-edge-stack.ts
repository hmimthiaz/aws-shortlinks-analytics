import * as cdk from 'aws-cdk-lib'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import * as wafv2 from 'aws-cdk-lib/aws-wafv2'
import type { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { siteHosts, siteNames } from './naming.js'

export interface McpEdgeStackProps extends cdk.StackProps {
  config: DeployConfig
}

export type McpEdgeRefs =
  { kind: 'direct'; certificateArn: string; webAclArn: string } | { kind: 'parameters' }

export class McpEdgeStack extends cdk.Stack {
  readonly certificateArn: string
  readonly webAclArn: string
  private readonly sameRegion: boolean

  constructor(scope: Construct, id: string, props: McpEdgeStackProps) {
    const sameRegion = props.config.region === 'us-east-1'
    super(scope, id, { ...props, crossRegionReferences: !sameRegion })
    const { config } = props
    this.sameRegion = sameRegion
    const names = siteNames(config.stackSlug)

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.domain,
    })

    const certificate = new acm.Certificate(this, 'McpCertificate', {
      domainName: siteHosts(config.domain, config.subdomains).mcp,
      validation: acm.CertificateValidation.fromDns(zone),
    })

    const rateRule = (
      name: string,
      priority: number,
      limit: number,
      scopeDownStatement?: wafv2.CfnWebACL.StatementProperty,
    ): wafv2.CfnWebACL.RuleProperty => ({
      name,
      priority,
      action: { block: {} },
      statement: {
        rateBasedStatement: {
          limit,
          aggregateKeyType: 'IP',
          evaluationWindowSec: 300,
          ...(scopeDownStatement ? { scopeDownStatement } : {}),
        },
      },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: name,
        sampledRequestsEnabled: false,
      },
    })

    const acl = new wafv2.CfnWebACL(this, 'McpAcl', {
      name: names.mcpAcl,
      scope: 'CLOUDFRONT',
      defaultAction: { allow: {} },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: 'mcp-acl',
        sampledRequestsEnabled: false,
      },
      rules: [
        rateRule('mcp-rate-limit-per-ip', 0, config.mcpWafRateLimitPer5Min),
        ...(config.mcpPricingPlan === 'pro'
          ? [
              rateRule('mcp-oauth-rate-limit-per-ip', 1, config.mcpOauthWafRateLimitPer5Min, {
                byteMatchStatement: {
                  fieldToMatch: { uriPath: {} },
                  positionalConstraint: 'STARTS_WITH',
                  searchString: '/oauth/',
                  textTransformations: [{ priority: 0, type: 'NONE' }],
                },
              }),
            ]
          : []),
      ],
    })

    this.certificateArn = certificate.certificateArn
    this.webAclArn = acl.attrArn

    if (sameRegion) {
      new ssm.StringParameter(this, 'CertificateArnParam', {
        parameterName: `${names.mcpEdgeParameters}/certificate-arn`,
        stringValue: certificate.certificateArn,
      })
      new ssm.StringParameter(this, 'WebAclArnParam', {
        parameterName: `${names.mcpEdgeParameters}/web-acl-arn`,
        stringValue: acl.attrArn,
      })
    }
  }

  edgeRefs(): McpEdgeRefs {
    return this.sameRegion
      ? { kind: 'parameters' }
      : { kind: 'direct', certificateArn: this.certificateArn, webAclArn: this.webAclArn }
  }
}
