import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import type * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as targets from 'aws-cdk-lib/aws-route53-targets'
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager'
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment'
import * as scheduler from 'aws-cdk-lib/aws-scheduler'
import * as schedulerTargets from 'aws-cdk-lib/aws-scheduler-targets'
import type { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { AppCognito } from './app-cognito.js'
import { AppFunction } from './app-function.js'
import { appBinaryFiles, buildAppPages } from './app-pages.js'
import { JobsFunction } from './jobs-function.js'
import { siteHosts, siteNames } from './naming.js'
import { SiteBucket } from './site-bucket.js'
import { deployTypedFiles } from './typed-files.js'
import {
  acknowledge,
  acknowledgeBucketDeployment,
  arnWildcard,
  CLOUDFRONT_GEO,
  CLOUDFRONT_LOGGING_V2,
  FUNCTION_VERSIONS,
} from './nag.js'

export interface AppSiteStackProps extends cdk.StackProps {
  config: DeployConfig
  appCertificate: acm.ICertificate
  authCertificate: acm.ICertificate
  webAclArn: string
  blockedCodesFile: string
}

export class AppSiteStack extends cdk.Stack {
  readonly cognito: AppCognito
  readonly api: AppFunction
  readonly jobs: JobsFunction
  readonly pages: SiteBucket
  readonly distribution: cloudfront.Distribution

  constructor(scope: Construct, id: string, props: AppSiteStackProps) {
    super(scope, id, { ...props, crossRegionReferences: true })
    const { config, appCertificate, authCertificate, webAclArn, blockedCodesFile } = props
    const names = siteNames(config.stackSlug)
    const hosts = siteHosts(config.domain, config.subdomains)

    this.cognito = new AppCognito(this, 'Auth', { config, certificate: authCertificate })
    const linkTable = dynamodb.Table.fromTableName(this, 'Links', names.table)
    const statsTable = dynamodb.Table.fromTableName(this, 'Stats', names.statsTable)
    this.api = new AppFunction(this, 'Api', {
      config,
      linkTable,
      statsTable,
      userPoolId: this.cognito.userPool.userPoolId,
      userPoolClientId: this.cognito.client.userPoolClientId,
      blockedCodesFile,
    })
    this.jobs = new JobsFunction(this, 'Jobs', {
      config,
      linkTable,
      statsTable,
      userPool: this.cognito.userPool,
    })
    new scheduler.Schedule(this, 'CleanupSchedule', {
      scheduleName: names.cleanupSchedule,
      schedule: scheduler.ScheduleExpression.cron({
        minute: '0',
        hour: String(config.limits.cleanupHourLocal),
        timeZone: cdk.TimeZone.of(config.timeZone),
      }),
      target: new schedulerTargets.LambdaInvoke(this.jobs.fn, {
        input: scheduler.ScheduleTargetInput.fromObject({ mode: 'cleanup' }),
      }),
    })
    new scheduler.Schedule(this, 'DigestSchedule', {
      scheduleName: names.digestSchedule,
      schedule: scheduler.ScheduleExpression.cron({
        minute: '0',
        hour: digestHours(
          config.limits.requestDigestHourLocal,
          config.limits.requestDigestEveryHours,
        ),
        timeZone: cdk.TimeZone.of(config.timeZone),
      }),
      target: new schedulerTargets.LambdaInvoke(this.jobs.fn, {
        input: scheduler.ScheduleTargetInput.fromObject({ mode: 'digest' }),
      }),
    })
    const addressKey = new secretsmanager.Secret(this, 'AddressKey', {
      secretName: names.addressKeySecret,
      description: 'Key for the keyed hash of invited and rejected email addresses',
      generateSecretString: { passwordLength: 64, excludePunctuation: true },
      removalPolicy: cdk.RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
    })
    acknowledge(addressKey, {
      rule: 'SMG4',
      reason: 'HMAC key for stored address hashes; rotation would invalidate every stored hash.',
    })
    acknowledge(this, { rule: arnWildcard(this.jobs.fn, ':*'), reason: FUNCTION_VERSIONS })
    for (const fn of [this.api.fn, this.jobs.fn]) {
      addressKey.grantRead(fn)
      fn.addEnvironment('ADDRESS_KEY_SECRET', names.addressKeySecret)
    }
    this.pages = new SiteBucket(this, 'Pages')

    const appRoutes = config.mcpEnabled
      ? new cloudfront.Function(this, 'AppRoutes', {
          functionName: names.appRoutesFunction,
          runtime: cloudfront.FunctionRuntime.JS_2_0,
          code: cloudfront.FunctionCode.fromFile({
            filePath: fileURLToPath(
              new URL('./cloudfront-functions/app-routes.js', import.meta.url),
            ),
          }),
        })
      : undefined

    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      domainNames: [hosts.app],
      certificate: appCertificate,
      webAclId: webAclArn,
      defaultRootObject: 'index.html',
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      enableIpv6: true,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(this.pages.bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        compress: true,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        ...(appRoutes
          ? {
              functionAssociations: [
                {
                  function: appRoutes,
                  eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
                },
              ],
            }
          : {}),
      },
      additionalBehaviors: {
        '/api/*': {
          origin: origins.FunctionUrlOrigin.withOriginAccessControl(this.api.url, {
            readTimeout: cdk.Duration.seconds(config.limits.appFunctionTimeoutSeconds + 1),
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          compress: true,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        },
      },
    })

    acknowledge(
      this.distribution,
      CLOUDFRONT_GEO,
      config.appPricingPlan === 'free'
        ? {
            rule: 'CFR3',
            reason:
              'On the CloudFront Free plan, which refuses standard access logs; appPricingPlan pro or payAsYouGo turns them on.',
          }
        : CLOUDFRONT_LOGGING_V2,
    )

    const logGroup = new logs.LogGroup(this, 'PageFilesLogs', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })
    const pageFiles = new s3deploy.BucketDeployment(this, 'PageFiles', {
      destinationBucket: this.pages.bucket,
      sources: [...buildAppPages(config.domain)].map(([key, body]) =>
        s3deploy.Source.data(key, body),
      ),
      cacheControl: [s3deploy.CacheControl.fromString('no-cache')],
      distribution: this.distribution,
      distributionPaths: ['/*'],
      exclude: ['*.ico', '*.png', 'fonts/*'],
      logGroup,
    })
    acknowledgeBucketDeployment(pageFiles)
    const icons = deployTypedFiles(this, 'AppIcons', {
      bucket: this.pages.bucket,
      files: appBinaryFiles(),
      extensions: ['.ico', '.png'],
      dirs: [''],
      cacheControl: 'public, max-age=86400',
      logGroup,
      distribution: this.distribution,
      distributionPaths: ['/favicon.ico', '/favicon.svg', '/apple-touch-icon.png'],
    })
    const fonts = deployTypedFiles(this, 'AppFonts', {
      bucket: this.pages.bucket,
      files: appBinaryFiles(),
      extensions: ['.woff2'],
      dirs: ['fonts/'],
      cacheControl: 'public, max-age=86400',
      logGroup,
      distribution: this.distribution,
      distributionPaths: ['/fonts/*'],
    })
    for (const d of [...icons, ...fonts]) {
      pageFiles.node.findChild('CustomResource').node.addDependency(d)
    }

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.domain,
    })
    const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution))
    new route53.ARecord(this, 'AdminRecord', { zone, recordName: hosts.app, target })
    new route53.AaaaRecord(this, 'AdminRecordIpv6', { zone, recordName: hosts.app, target })
  }
}

// The cron hour field for the digest: the start hour alone, or every `every` hours from it,
// wrapping past midnight, in ascending order.
export function digestHours(start: number, every: false | 2 | 4 | 6): string {
  if (every === false) return String(start)
  const hours = Array.from({ length: 24 / every }, (_, k) => (start + k * every) % 24)
  return hours.sort((a, b) => a - b).join(',')
}
