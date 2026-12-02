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
}

export class LogsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: LogsStackProps) {
    super(scope, id, { ...props, crossRegionReferences: true })
    const names = siteNames(props.config.domain)

    const logGroup = new logs.LogGroup(this, 'AccessLogs', {
      logGroupName: names.accessLogGroup,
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

    const subscription = new logs.SubscriptionFilter(this, 'ToFirehose', {
      logGroup,
      filterName: names.accessLogSubscription,
      filterPattern: logs.FilterPattern.allEvents(),
      destination: new destinations.FirehoseDestination(
        firehose.DeliveryStream.fromDeliveryStreamArn(this, 'Stream', props.deliveryStreamArn),
      ),
    })

    const logGroupArn = this.formatArn({
      service: 'logs',
      resource: 'log-group',
      resourceName: names.accessLogGroup,
      arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
    })
    const distributionArn = this.formatArn({
      service: 'cloudfront',
      region: '',
      resource: 'distribution',
      resourceName: props.distributionId,
    })

    const source = new logs.CfnDeliverySource(this, 'DeliverySource', {
      name: names.accessLogSource,
      logType: 'ACCESS_LOGS',
      resourceArn: distributionArn,
    })
    const destination = new logs.CfnDeliveryDestination(this, 'DeliveryDestination', {
      name: names.accessLogDestination,
      destinationResourceArn: logGroupArn,
      outputFormat: 'json',
    })
    destination.node.addDependency(logGroup)

    const delivery = new logs.CfnDelivery(this, 'Delivery', {
      deliverySourceName: names.accessLogSource,
      deliveryDestinationArn: destination.attrArn,
      recordFields: accessLogRecordFields(),
    })
    delivery.addResourceDependency(source)
    delivery.node.addDependency(logGroup)
    delivery.node.addDependency(subscription)
  }
}
