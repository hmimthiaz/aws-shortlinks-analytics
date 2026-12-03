import * as cdk from 'aws-cdk-lib'
import * as glue from 'aws-cdk-lib/aws-glue'
import * as s3 from 'aws-cdk-lib/aws-s3'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { accessLogColumns } from './access-log-fields.js'
import { siteNames } from './naming.js'
import { acknowledge } from './nag.js'

export const ACCESS_LOG_PREFIX = 'access/'
export const ACCESS_LOG_ERROR_PREFIX = 'errors/'
export const APP_ACCESS_LOG_PREFIX = 'app-access/'
export const APP_ACCESS_LOG_ERROR_PREFIX = 'app-errors/'

export interface AccessLogStoreProps {
  config: DeployConfig
}

export class AccessLogStore extends Construct {
  readonly bucket: s3.Bucket
  readonly database: glue.CfnDatabase
  readonly table: glue.CfnTable

  constructor(scope: Construct, id: string, props: AccessLogStoreProps) {
    super(scope, id)
    const names = siteNames(props.config.domain)
    const catalogId = cdk.Stack.of(this).account

    this.bucket = new s3.Bucket(this, 'Bucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
      lifecycleRules: [
        {
          expiration: cdk.Duration.days(396),
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
    })

    acknowledge(this.bucket, {
      rule: 'S1',
      reason: 'This bucket is the access-log destination; logging it would recurse.',
    })

    this.database = new glue.CfnDatabase(this, 'Database', {
      catalogId,
      databaseInput: { name: names.glueDatabase },
    })

    const location = `s3://${this.bucket.bucketName}/${ACCESS_LOG_PREFIX}`
    this.table = new glue.CfnTable(this, 'Table', {
      catalogId,
      databaseName: names.glueDatabase,
      tableInput: {
        name: names.accessLogTable,
        tableType: 'EXTERNAL_TABLE',
        partitionKeys: [{ name: 'dt', type: 'string' }],
        storageDescriptor: {
          columns: accessLogColumns(),
          location,
          inputFormat: 'org.apache.hadoop.hive.ql.io.parquet.MapredParquetInputFormat',
          outputFormat: 'org.apache.hadoop.hive.ql.io.parquet.MapredParquetOutputFormat',
          serdeInfo: {
            serializationLibrary: 'org.apache.hadoop.hive.ql.io.parquet.serde.ParquetHiveSerDe',
          },
        },
        parameters: {
          classification: 'parquet',
          EXTERNAL: 'TRUE',
          'projection.enabled': 'true',
          'projection.dt.type': 'date',
          'projection.dt.format': 'yyyy-MM-dd-HH',
          'projection.dt.range': 'NOW-14MONTHS,NOW',
          'projection.dt.interval': '1',
          'projection.dt.interval.unit': 'HOURS',
          'storage.location.template': `${location}dt=\${dt}/`,
        },
      },
    })
    this.table.addResourceDependency(this.database)
  }
}
