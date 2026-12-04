import * as cdk from 'aws-cdk-lib'
import * as firehose from 'aws-cdk-lib/aws-kinesisfirehose'
import * as logs from 'aws-cdk-lib/aws-logs'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { accessLogColumnMappings } from './access-log-fields.js'
import type { AccessLogStore } from './access-log-store.js'
import { acknowledge } from './nag.js'
import { siteNames } from './naming.js'

export interface AccessLogStreamProps {
  config: DeployConfig
  store: AccessLogStore
}

export class AccessLogStream extends Construct {
  readonly stream: firehose.DeliveryStream

  constructor(scope: Construct, id: string, props: AccessLogStreamProps) {
    super(scope, id)
    const { config, store } = props

    const errors = new logs.LogGroup(this, 'StreamErrors', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })

    const destination = new firehose.S3Bucket(store.bucket, {
      processors: [
        new firehose.DecompressionProcessor(),
        new firehose.CloudWatchLogProcessor({ dataMessageExtraction: true }),
      ],
      dataFormatConversion: {
        schemaConfiguration: firehose.SchemaConfiguration.fromCfnTable(store.table),
        inputFormat: new firehose.OpenXJsonInputFormat({
          columnToJsonKeyMappings: accessLogColumnMappings(),
        }),
        outputFormat: new firehose.ParquetOutputFormat(),
      },
      bufferingInterval: cdk.Duration.seconds(900),
      bufferingSize: cdk.Size.mebibytes(128),
      dataOutputPrefix: 'access/dt=!{timestamp:yyyy-MM-dd-HH}/',
      errorOutputPrefix: 'errors/!{firehose:error-output-type}/dt=!{timestamp:yyyy-MM-dd-HH}/',
      loggingConfig: new firehose.EnableLogging(errors),
    })

    this.stream = new firehose.DeliveryStream(this, 'Stream', {
      deliveryStreamName: siteNames(config.stackSlug).accessLogStream,
      destination,
      encryption: firehose.StreamEncryption.awsOwnedKey(),
    })
    acknowledge(this.stream.node.findChild('S3 Destination Role'), {
      rule: 'IAM5',
      reason:
        'CDK Firehose destination grant: S3 actions are scoped to the access-log bucket and CDK grants glue:GetSchemaVersion for Parquet conversion.',
    })
  }
}
