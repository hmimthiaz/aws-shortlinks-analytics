import * as cdk from 'aws-cdk-lib'
import type * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as budgets from 'aws-cdk-lib/aws-budgets'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import type { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { siteNames } from './naming.js'
import { RedirectDistribution } from './redirect-distribution.js'
import { RedirectFunction } from './redirect-function.js'
import { SiteBucket } from './site-bucket.js'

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

  constructor(scope: Construct, id: string, props: AppStackProps) {
    super(scope, id, { ...props, crossRegionReferences: true })
    const { config, certificate, webAclArn } = props

    this.table = new dynamodb.Table(this, 'Data', {
      tableName: siteNames(config.domain).table,
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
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
    new cdk.CfnOutput(this, 'DistributionDomainName', {
      value: this.cdn.distribution.distributionDomainName,
    })

    const subscribers = [{ subscriptionType: 'EMAIL', address: config.adminEmail }]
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
