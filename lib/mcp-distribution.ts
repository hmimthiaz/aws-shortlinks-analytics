import * as cdk from 'aws-cdk-lib'
import type * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as targets from 'aws-cdk-lib/aws-route53-targets'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import type { McpFunction } from './mcp-function.js'
import { mcpTokenFunctionCode, mcpTokenMode } from './mcp-token-function.js'
import { siteHosts, siteNames } from './naming.js'
import { acknowledge, CLOUDFRONT_GEO, CLOUDFRONT_LOGGING_V2 } from './nag.js'

export interface McpDistributionProps {
  config: DeployConfig
  fn: McpFunction
  certificate: acm.ICertificate
  webAclArn: string
}

export class McpDistribution extends Construct {
  readonly distribution: cloudfront.Distribution

  constructor(scope: Construct, id: string, props: McpDistributionProps) {
    super(scope, id)
    const { config, fn, certificate, webAclArn } = props
    const names = siteNames(config.stackSlug)
    const hosts = siteHosts(config.domain, config.subdomains)

    const originSecret = cdk.SecretValue.secretsManager(
      names.mcpOriginSecret,
      config.mcpOriginSecretVersionId ? { versionId: config.mcpOriginSecretVersionId } : {},
    )
    const origin = new origins.FunctionUrlOrigin(fn.url, {
      customHeaders: { 'x-origin-verify': originSecret.unsafeUnwrap() },
      readTimeout: cdk.Duration.seconds(config.mcpFunctionTimeoutSeconds + 1),
    })

    const mode = mcpTokenMode(config.mcpPricingPlan)
    const store =
      mode === 'signature'
        ? new cloudfront.KeyValueStore(this, 'Keys', { keyValueStoreName: names.mcpKeyStore })
        : undefined
    const tokenFn = new cloudfront.Function(this, 'TokenCheck', {
      functionName: names.mcpTokenFunction,
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(mcpTokenFunctionCode(hosts.mcp, mode)),
      ...(store ? { keyValueStore: store } : {}),
    })

    const behavior: cloudfront.BehaviorOptions = {
      origin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      compress: true,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
    }

    const mcpHeaders =
      config.mcpPricingPlan === 'pro'
        ? new cloudfront.ResponseHeadersPolicy(this, 'McpHeaders', {
            responseHeadersPolicyName: names.mcpResponseHeaders,
            securityHeadersBehavior: {
              contentTypeOptions: { override: true },
              frameOptions: {
                frameOption: cloudfront.HeadersFrameOption.SAMEORIGIN,
                override: false,
              },
              referrerPolicy: {
                referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
                override: false,
              },
              strictTransportSecurity: {
                accessControlMaxAge: cdk.Duration.seconds(31_536_000),
                override: false,
              },
              xssProtection: { protection: true, modeBlock: true, override: false },
            },
            customHeadersBehavior: {
              customHeaders: [
                {
                  header: 'www-authenticate',
                  value: `Bearer resource_metadata="https://${hosts.mcp}/.well-known/oauth-protected-resource"`,
                  override: false,
                },
              ],
            },
            removeHeaders: ['x-amzn-remapped-www-authenticate'],
          })
        : cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS

    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      domainNames: [hosts.mcp],
      certificate,
      webAclId: webAclArn,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      enableIpv6: true,
      defaultBehavior: behavior,
      additionalBehaviors: {
        '/mcp': {
          ...behavior,
          responseHeadersPolicy: mcpHeaders,
          functionAssociations: [
            { function: tokenFn, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
          ],
        },
      },
    })

    acknowledge(
      this.distribution,
      CLOUDFRONT_GEO,
      config.mcpPricingPlan === 'free'
        ? {
            rule: 'CFR3',
            reason:
              'On the CloudFront Free plan, which refuses standard access logs; mcpPricingPlan pro turns them on.',
          }
        : CLOUDFRONT_LOGGING_V2,
    )

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.domain,
    })
    const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution))
    new route53.ARecord(this, 'Record', { zone, recordName: hosts.mcp, target })
    new route53.AaaaRecord(this, 'RecordIpv6', { zone, recordName: hosts.mcp, target })
  }
}
