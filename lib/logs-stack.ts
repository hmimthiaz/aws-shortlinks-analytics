import * as cdk from 'aws-cdk-lib'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as firehose from 'aws-cdk-lib/aws-kinesisfirehose'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as destinations from 'aws-cdk-lib/aws-logs-destinations'
import type { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { accessLogRecordFields } from './access-log-fields.js'
import { siteNames } from './naming.js'

export interface LogsStackProps extends cdk.StackProps {
  config: DeployConfig
  distributionId: string
  deliveryStreamArn: string
  appDistributionId: string
  appDeliveryStreamArn: string
}

interface AccessLogDelivery {
  idPrefix: string
  distributionId: string
  deliveryStreamArn: string
  logGroupName: string
  sourceName: string
  destinationName: string
  subscriptionName: string
}

export class LogsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: LogsStackProps) {
    super(scope, id, { ...props, crossRegionReferences: true })
    const names = siteNames(props.config.domain)

    this.deliverAccessLogs({
      idPrefix: '',
      distributionId: props.distributionId,
      deliveryStreamArn: props.deliveryStreamArn,
      logGroupName: names.accessLogGroup,
      sourceName: names.accessLogSource,
      destinationName: names.accessLogDestination,
      subscriptionName: names.accessLogSubscription,
    })
    this.deliverAccessLogs({
      idPrefix: 'App',
      distributionId: props.appDistributionId,
      deliveryStreamArn: props.appDeliveryStreamArn,
      logGroupName: names.appAccessLogGroup,
      sourceName: names.appAccessLogSource,
      destinationName: names.appAccessLogDestination,
      subscriptionName: names.appAccessLogSubscription,
    })
  }

  private deliverAccessLogs(d: AccessLogDelivery): void {
    const logGroup = new logs.LogGroup(this, `${d.idPrefix}AccessLogs`, {
      logGroupName: d.logGroupName,
      retention: logs.RetentionDays.ONE_DAY,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })
    logGroup.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal('delivery.logs.amazonaws.com')],
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [logGroup.logGroupArn],
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
          ArnLike: { 'aws:SourceArn': this.formatArn({ service: 'logs', resource: '*' }) },
        },
      }),
    )

    const subscription = new logs.SubscriptionFilter(this, `${d.idPrefix}ToFirehose`, {
      logGroup,
      filterName: d.subscriptionName,
      filterPattern: logs.FilterPattern.allEvents(),
      destination: new destinations.FirehoseDestination(
        firehose.DeliveryStream.fromDeliveryStreamArn(
          this,
          `${d.idPrefix}Stream`,
          d.deliveryStreamArn,
        ),
      ),
    })

    const logGroupArn = this.formatArn({
      service: 'logs',
      resource: 'log-group',
      resourceName: d.logGroupName,
      arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
    })
    const distributionArn = this.formatArn({
      service: 'cloudfront',
      region: '',
      resource: 'distribution',
      resourceName: d.distributionId,
    })

    const source = new logs.CfnDeliverySource(this, `${d.idPrefix}DeliverySource`, {
      name: d.sourceName,
      logType: 'ACCESS_LOGS',
      resourceArn: distributionArn,
    })
    const destination = new logs.CfnDeliveryDestination(this, `${d.idPrefix}DeliveryDestination`, {
      name: d.destinationName,
      destinationResourceArn: logGroupArn,
      outputFormat: 'json',
    })
    destination.node.addDependency(logGroup)

    const delivery = new logs.CfnDelivery(this, `${d.idPrefix}Delivery`, {
      deliverySourceName: d.sourceName,
      deliveryDestinationArn: destination.attrArn,
      recordFields: accessLogRecordFields(),
    })
    delivery.addResourceDependency(source)
    delivery.node.addDependency(logGroup)
    delivery.node.addDependency(subscription)
  }
}
