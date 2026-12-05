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
  appDistributionId: string
  deliveryStreamArn: string
}

interface AccessLogDelivery {
  ids: { group: string; source: string; destination: string; delivery: string }
  logGroupName: string
  retention: logs.RetentionDays
  sourceName: string
  destinationName: string
  distributionId: string
}

export class LogsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: LogsStackProps) {
    super(scope, id, { ...props, crossRegionReferences: true })
    const names = siteNames(props.config.stackSlug)

    const redirect = this.deliverAccessLogs({
      ids: {
        group: 'AccessLogs',
        source: 'DeliverySource',
        destination: 'DeliveryDestination',
        delivery: 'Delivery',
      },
      logGroupName: names.accessLogGroup,
      retention: logs.RetentionDays.ONE_DAY,
      sourceName: names.accessLogSource,
      destinationName: names.accessLogDestination,
      distributionId: props.distributionId,
    })
    const subscription = new logs.SubscriptionFilter(this, 'ToFirehose', {
      logGroup: redirect.logGroup,
      filterName: names.accessLogSubscription,
      filterPattern: logs.FilterPattern.allEvents(),
      destination: new destinations.FirehoseDestination(
        firehose.DeliveryStream.fromDeliveryStreamArn(this, 'Stream', props.deliveryStreamArn),
      ),
    })
    redirect.delivery.node.addDependency(subscription)

    // App access logs stay in their own log group, never subscribed to the click pipeline.
    if (props.config.appPricingPlan !== 'free') {
      this.deliverAccessLogs({
        ids: {
          group: 'AppAccessLogs',
          source: 'AppDeliverySource',
          destination: 'AppDeliveryDestination',
          delivery: 'AppDelivery',
        },
        logGroupName: names.appAccessLogGroup,
        retention: logs.RetentionDays.ONE_MONTH,
        sourceName: names.appAccessLogSource,
        destinationName: names.appAccessLogDestination,
        distributionId: props.appDistributionId,
      })
    }

    const { config } = props
    if (config.mcpEnabled && config.mcpPricingPlan === 'pro' && config.mcpDistributionId) {
      this.deliverAccessLogs({
        ids: {
          group: 'McpAccessLogs',
          source: 'McpDeliverySource',
          destination: 'McpDeliveryDestination',
          delivery: 'McpDelivery',
        },
        logGroupName: names.mcpAccessLogGroup,
        retention: logs.RetentionDays.ONE_MONTH,
        sourceName: names.mcpAccessLogSource,
        destinationName: names.mcpAccessLogDestination,
        distributionId: config.mcpDistributionId,
      })
    }
  }

  private deliverAccessLogs(props: AccessLogDelivery): {
    logGroup: logs.LogGroup
    delivery: logs.CfnDelivery
  } {
    const logGroup = new logs.LogGroup(this, props.ids.group, {
      logGroupName: props.logGroupName,
      retention: props.retention,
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

    const logGroupArn = this.formatArn({
      service: 'logs',
      resource: 'log-group',
      resourceName: props.logGroupName,
      arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
    })
    const distributionArn = this.formatArn({
      service: 'cloudfront',
      region: '',
      resource: 'distribution',
      resourceName: props.distributionId,
    })

    const source = new logs.CfnDeliverySource(this, props.ids.source, {
      name: props.sourceName,
      logType: 'ACCESS_LOGS',
      resourceArn: distributionArn,
    })
    const destination = new logs.CfnDeliveryDestination(this, props.ids.destination, {
      name: props.destinationName,
      destinationResourceArn: logGroupArn,
      outputFormat: 'json',
    })
    destination.node.addDependency(logGroup)

    const delivery = new logs.CfnDelivery(this, props.ids.delivery, {
      deliverySourceName: props.sourceName,
      deliveryDestinationArn: destination.attrArn,
      recordFields: accessLogRecordFields(),
    })
    delivery.addResourceDependency(source)
    delivery.node.addDependency(logGroup)
    return { logGroup, delivery }
  }
}
