import { fileURLToPath } from 'node:url'
import type * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins'
import type * as lambda from 'aws-cdk-lib/aws-lambda'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as targets from 'aws-cdk-lib/aws-route53-targets'
import type * as s3 from 'aws-cdk-lib/aws-s3'
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { siteNames } from './naming.js'
import { renderSite, SITE_DIR } from './site-bucket.js'

export interface RedirectDistributionProps {
  config: DeployConfig
  functionUrl: lambda.IFunctionUrl
  siteBucket: s3.IBucket
  certificate: acm.ICertificate
  webAclArn: string
}

function functionCode(file: string): cloudfront.FunctionCode {
  return cloudfront.FunctionCode.fromFile({
    filePath: fileURLToPath(new URL(`./cloudfront-functions/${file}`, import.meta.url)),
  })
}

export class RedirectDistribution extends Construct {
  readonly distribution: cloudfront.Distribution

  constructor(scope: Construct, id: string, props: RedirectDistributionProps) {
    super(scope, id)
    const { config, functionUrl, siteBucket, certificate, webAclArn } = props
    const names = siteNames(config.domain)

    const referrerFunction = new cloudfront.Function(this, 'ReferrerHost', {
      functionName: names.referrerFunction,
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: functionCode('referrer-host.js'),
    })
    const siteIndexFunction = new cloudfront.Function(this, 'SiteIndex', {
      functionName: `${names.prefix}-site-index`,
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: functionCode('site-index.js'),
    })

    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      domainNames: [config.domain],
      certificate,
      webAclId: webAclArn,
      defaultRootObject: 'site/index.html',
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      enableIpv6: true,
      defaultBehavior: {
        origin: origins.FunctionUrlOrigin.withOriginAccessControl(functionUrl),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        compress: true,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        functionAssociations: [
          {
            function: referrerFunction,
            eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
          },
        ],
      },
      additionalBehaviors: {
        '/site/*': {
          origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
          compress: true,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
          functionAssociations: [
            {
              function: siteIndexFunction,
              eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
            },
          ],
        },
      },
    })

    new s3deploy.BucketDeployment(this, 'SiteFiles', {
      destinationBucket: siteBucket,
      destinationKeyPrefix: 'site/',
      sources: [...renderSite(SITE_DIR, config.domain)].map(([key, body]) =>
        s3deploy.Source.data(key, body),
      ),
      distribution: this.distribution,
      distributionPaths: ['/site/*', '/'],
    })

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.domain,
    })
    const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution))
    new route53.ARecord(this, 'Apex', { zone, target })
    new route53.AaaaRecord(this, 'ApexIpv6', { zone, target })
  }
}
