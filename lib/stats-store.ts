import * as cdk from 'aws-cdk-lib'
import * as athena from 'aws-cdk-lib/aws-athena'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as s3 from 'aws-cdk-lib/aws-s3'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { siteNames } from './naming.js'
import { acknowledge } from './nag.js'

export const RESULTS_PREFIX = 'results/'

export interface StatsStoreProps {
  config: DeployConfig
}

export class StatsStore extends Construct {
  readonly statsTable: dynamodb.Table
  readonly resultsBucket: s3.Bucket
  readonly workgroup: athena.CfnWorkGroup
  readonly workgroupName: string
  readonly workgroupArn: string

  constructor(scope: Construct, id: string, props: StatsStoreProps) {
    super(scope, id)
    const names = siteNames(props.config.stackSlug)

    this.statsTable = new dynamodb.Table(this, 'Totals', {
      tableName: names.statsTable,
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
    })

    this.resultsBucket = new s3.Bucket(this, 'Results', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      lifecycleRules: [
        {
          expiration: cdk.Duration.days(7),
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
    })

    acknowledge(this.resultsBucket, {
      rule: 'S1',
      reason: 'Athena query scratch space whose objects expire after 7 days.',
    })

    this.workgroupName = names.statsWorkgroup
    this.workgroup = new athena.CfnWorkGroup(this, 'Workgroup', {
      name: names.statsWorkgroup,
      state: 'ENABLED',
      recursiveDeleteOption: true,
      workGroupConfiguration: {
        enforceWorkGroupConfiguration: true,
        bytesScannedCutoffPerQuery: 1073741824,
        publishCloudWatchMetricsEnabled: true,
        engineVersion: { selectedEngineVersion: 'Athena engine version 3' },
        resultConfiguration: {
          outputLocation: `s3://${this.resultsBucket.bucketName}/${RESULTS_PREFIX}`,
          encryptionConfiguration: { encryptionOption: 'SSE_S3' },
        },
      },
    })
    this.workgroupArn = cdk.Stack.of(this).formatArn({
      service: 'athena',
      resource: 'workgroup',
      resourceName: names.statsWorkgroup,
    })
  }
}
