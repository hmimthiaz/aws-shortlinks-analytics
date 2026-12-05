import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import type * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins'
import type * as lambda from 'aws-cdk-lib/aws-lambda'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as targets from 'aws-cdk-lib/aws-route53-targets'
import type * as s3 from 'aws-cdk-lib/aws-s3'
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment'
import { Construct } from 'constructs'
import { type DeployConfig, mcpPublic } from '../config/schema.js'
import { NEUTRAL_SITE, type LoadedSite } from '../config/site-load.js'
import { invalidationPaths } from '../src/shared/site-pages.js'
import { siteNames } from './naming.js'
import { referrerFunctionCode } from './referrer-function.js'
import { renderSite, SITE_DIR, siteBinaryFiles, siteValuesFromConfig } from './site-bucket.js'
import { BINARY_DIRS, deployTypedFiles } from './typed-files.js'
import {
  acknowledge,
  acknowledgeBucketDeployment,
  CLOUDFRONT_GEO,
  CLOUDFRONT_LOGGING_V2,
} from './nag.js'

export interface RedirectDistributionProps {
  config: DeployConfig
  functionUrl: lambda.IFunctionUrl
  siteBucket: s3.IBucket
  certificate: acm.ICertificate
  webAclArn: string
  site?: LoadedSite
}

function functionCode(file: string): cloudfront.FunctionCode {
  return cloudfront.FunctionCode.fromFile({
    filePath: fileURLToPath(new URL(`./cloudfront-functions/${file}`, import.meta.url)),
  })
}

export class RedirectDistribution extends Construct {
  readonly distribution: cloudfront.Distribution
  readonly siteFiles: s3deploy.BucketDeployment

  constructor(scope: Construct, id: string, props: RedirectDistributionProps) {
    super(scope, id)
    const { config, functionUrl, siteBucket, certificate, webAclArn } = props
    const names = siteNames(config.stackSlug)
    const values = siteValuesFromConfig(
      config,
      props.site ?? NEUTRAL_SITE,
      new Date().getFullYear(),
    )

    const referrerFunction = new cloudfront.Function(this, 'ReferrerHost', {
      functionName: names.referrerFunction,
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(
        referrerFunctionCode({ domain: config.domain, mcpPublished: mcpPublic(config) }),
      ),
    })
    const siteIndexFunction = new cloudfront.Function(this, 'SiteIndex', {
      functionName: names.siteIndexFunction,
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: functionCode('site-index.js'),
    })

    const wwwHost = `www.${config.domain}`
    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      domainNames: config.redirectWww ? [config.domain, wwwHost] : [config.domain],
      certificate,
      webAclId: webAclArn,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      enableIpv6: true,
      errorResponses: [
        {
          httpStatus: 403,
          responseHttpStatus: 404,
          responsePagePath: '/site/404.html',
          ttl: cdk.Duration.seconds(60),
        },
      ],
      defaultBehavior: {
        origin: origins.FunctionUrlOrigin.withOriginAccessControl(functionUrl),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        compress: true,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        functionAssociations: [
          {
            function: referrerFunction,
            eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
          },
          ...(config.passUtmTags
            ? [
                {
                  function: new cloudfront.Function(this, 'UtmPassthrough', {
                    functionName: names.utmFunction,
                    runtime: cloudfront.FunctionRuntime.JS_2_0,
                    code: functionCode('utm-passthrough.js'),
                  }),
                  eventType: cloudfront.FunctionEventType.VIEWER_RESPONSE,
                },
              ]
            : []),
        ],
      },
      additionalBehaviors: {
        '/site/*': {
          origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
          compress: true,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
          responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
          functionAssociations: [
            {
              function: siteIndexFunction,
              eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
            },
          ],
        },
      },
    })

    acknowledge(this.distribution, CLOUDFRONT_GEO, CLOUDFRONT_LOGGING_V2)

    const logGroup = new logs.LogGroup(this, 'SiteFilesLogs', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })
    const siteFiles = new s3deploy.BucketDeployment(this, 'SiteFiles', {
      destinationBucket: siteBucket,
      destinationKeyPrefix: 'site/',
      sources: [...renderSite(SITE_DIR, values)].map(([key, body]) =>
        s3deploy.Source.data(key, body),
      ),
      exclude: BINARY_DIRS.map((d) => `${d}*`),
      cacheControl: [s3deploy.CacheControl.fromString('public, max-age=300')],
      distribution: this.distribution,
      distributionPaths: invalidationPaths({ domain: config.domain }),
      logGroup,
    })
    acknowledgeBucketDeployment(siteFiles)
    this.siteFiles = siteFiles

    const binary = deployTypedFiles(this, 'SiteBinary', {
      bucket: siteBucket,
      prefix: 'site/',
      files: siteBinaryFiles(SITE_DIR, values),
      dirs: BINARY_DIRS,
      cacheControl: 'public, max-age=604800',
      logGroup,
      distribution: this.distribution,
      distributionPaths: ['/site/assets/*'],
      prune: false,
    })
    const siteFilesUpload = siteFiles.node.findChild('CustomResource')
    for (const d of binary) siteFilesUpload.node.addDependency(d)

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.domain,
    })
    const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution))
    new route53.ARecord(this, 'Apex', { zone, target })
    new route53.AaaaRecord(this, 'ApexIpv6', { zone, target })
    if (config.redirectWww) {
      new route53.ARecord(this, 'WwwRecord', { zone, recordName: wwwHost, target })
      new route53.AaaaRecord(this, 'WwwRecordIpv6', { zone, recordName: wwwHost, target })
    }
  }
}
