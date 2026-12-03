import * as cdk from 'aws-cdk-lib'
import type * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as budgets from 'aws-cdk-lib/aws-budgets'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as sns from 'aws-cdk-lib/aws-sns'
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions'
import type { Construct } from 'constructs'
import { alertEmail, type DeployConfig } from '../config/schema.js'
import {
  ACCESS_LOG_ERROR_PREFIX,
  ACCESS_LOG_PREFIX,
  APP_ACCESS_LOG_ERROR_PREFIX,
  APP_ACCESS_LOG_PREFIX,
  AccessLogStore,
} from './access-log-store.js'
import { AccessLogStream } from './access-log-stream.js'
import { FetcherFunction } from './fetcher-function.js'
import { MailIdentity } from './mail-identity.js'
import { siteNames } from './naming.js'
import { RecheckJob } from './recheck-job.js'
import { RedirectDistribution } from './redirect-distribution.js'
import { RedirectFunction } from './redirect-function.js'
import { SiteBucket } from './site-bucket.js'
import { StatsFunctions } from './stats-functions.js'
import { StatsPipeline } from './stats-pipeline.js'
import { StatsStore } from './stats-store.js'
import { INDEX_NAME } from '../src/shared/table-keys.js'

const THROTTLES_THRESHOLD = 10

export interface AppStackProps extends cdk.StackProps {
  config: DeployConfig
  certificate: acm.ICertificate
  webAclArn: string
}

export class AppStack extends cdk.Stack {
  readonly table: dynamodb.Table
  readonly site: SiteBucket
  readonly redirect: RedirectFunction
  readonly cdn: RedirectDistribution
  readonly accessLogs: AccessLogStore
  readonly accessLogStream: AccessLogStream
  readonly appAccessLogStream: AccessLogStream
  readonly alerts: sns.Topic
  readonly statsStore: StatsStore
  readonly statsFunctions: StatsFunctions
  readonly stats: StatsPipeline
  readonly fetcher: FetcherFunction
  readonly recheck: RecheckJob
  readonly mail: MailIdentity

  constructor(scope: Construct, id: string, props: AppStackProps) {
    super(scope, id, { ...props, crossRegionReferences: true })
    const { config, certificate, webAclArn } = props

    this.table = new dynamodb.Table(this, 'Data', {
      tableName: siteNames(config.domain).table,
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      timeToLiveAttribute: 'ttl',
      removalPolicy: cdk.RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
    })
    this.table.addGlobalSecondaryIndex({
      indexName: INDEX_NAME,
      partitionKey: { name: 'gsi1pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'gsi1sk', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    })

    this.site = new SiteBucket(this, 'Site')
    this.redirect = new RedirectFunction(this, 'Redirect', {
      config,
      table: this.table,
      siteBucket: this.site.bucket,
    })
    this.cdn = new RedirectDistribution(this, 'RedirectCdn', {
      config,
      functionUrl: this.redirect.url,
      siteBucket: this.site.bucket,
      certificate,
      webAclArn,
    })
    const names = siteNames(config.domain)
    this.accessLogs = new AccessLogStore(this, 'AccessLogs', { config })
    this.accessLogStream = new AccessLogStream(this, 'AccessLogStream', {
      store: this.accessLogs,
      streamName: names.accessLogStream,
      dataPrefix: ACCESS_LOG_PREFIX,
      errorPrefix: ACCESS_LOG_ERROR_PREFIX,
    })
    this.appAccessLogStream = new AccessLogStream(this, 'AppAccessLogStream', {
      store: this.accessLogs,
      streamName: names.appAccessLogStream,
      dataPrefix: APP_ACCESS_LOG_PREFIX,
      errorPrefix: APP_ACCESS_LOG_ERROR_PREFIX,
    })

    this.alerts = new sns.Topic(this, 'Alerts', {
      topicName: names.alertsTopic,
      enforceSSL: true,
    })
    this.alerts.addSubscription(new subs.EmailSubscription(alertEmail(config)))
    new cloudwatch.Alarm(this, 'ThrottlesAlarm', {
      alarmName: names.throttlesAlarm,
      metric: this.redirect.fn.metricThrottles({
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: THROTTLES_THRESHOLD,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new actions.SnsAction(this.alerts))
    this.statsStore = new StatsStore(this, 'StatsStore', { config })
    this.statsFunctions = new StatsFunctions(this, 'StatsFunctions', {
      config,
      store: this.statsStore,
      linkTable: this.table,
    })
    this.stats = new StatsPipeline(this, 'Stats', {
      config,
      store: this.statsStore,
      functions: this.statsFunctions,
      accessLogs: this.accessLogs,
      alerts: this.alerts,
    })
    this.fetcher = new FetcherFunction(this, 'Fetcher', { config })
    this.recheck = new RecheckJob(this, 'Recheck', {
      config,
      table: this.table,
      fetcher: this.fetcher.fn,
      alerts: this.alerts,
    })
    this.mail = new MailIdentity(this, 'Mail', { config, alerts: this.alerts })
    new cdk.CfnOutput(this, 'DistributionDomainName', {
      value: this.cdn.distribution.distributionDomainName,
    })

    const subscribers = [{ subscriptionType: 'EMAIL', address: alertEmail(config) }]
    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetName: siteNames(config.domain).budget,
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: config.limits.monthlyBudgetUsd, unit: 'USD' },
      },
      notificationsWithSubscribers: [
        {
          notification: {
            notificationType: 'ACTUAL',
            comparisonOperator: 'GREATER_THAN',
            threshold: 80,
            thresholdType: 'PERCENTAGE',
          },
          subscribers,
        },
        {
          notification: {
            notificationType: 'FORECASTED',
            comparisonOperator: 'GREATER_THAN',
            threshold: 100,
            thresholdType: 'PERCENTAGE',
          },
          subscribers,
        },
      ],
    })
  }
}
