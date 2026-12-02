import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { StatsStore } from '../lib/stats-store.js'
import { testApp } from './helpers/app.js'

describe('StatsStore', () => {
  let stack: cdk.Stack
  let store: StatsStore
  let template: Template

  beforeAll(() => {
    stack = new cdk.Stack(testApp(), 'Test', {
      env: { account: '111111111111', region: 'eu-west-1' },
    })
    store = new StatsStore(stack, 'Stats', { config: loadConfig('test/fixtures/deploy.json') })
    template = Template.fromStack(stack)
  })

  it('creates the stats table kept on delete', () => {
    template.resourceCountIs('AWS::DynamoDB::Table', 1)
    template.hasResource('AWS::DynamoDB::Table', {
      DeletionPolicy: 'RetainExceptOnCreate',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        TableName: 'shortlinks-example-com-stats',
        KeySchema: [
          { AttributeName: 'pk', KeyType: 'HASH' },
          { AttributeName: 'sk', KeyType: 'RANGE' },
        ],
        AttributeDefinitions: [
          { AttributeName: 'pk', AttributeType: 'S' },
          { AttributeName: 'sk', AttributeType: 'S' },
        ],
        BillingMode: 'PAY_PER_REQUEST',
        PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
        DeletionProtectionEnabled: Match.absent(),
      },
    })
  })

  it('creates a private short-lived results bucket that is emptied on delete', () => {
    template.resourceCountIs('AWS::S3::Bucket', 1)
    template.hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'Delete',
      Properties: {
        BucketEncryption: {
          ServerSideEncryptionConfiguration: [
            { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
          ],
        },
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true,
          BlockPublicPolicy: true,
          IgnorePublicAcls: true,
          RestrictPublicBuckets: true,
        },
        LifecycleConfiguration: {
          Rules: Match.arrayWith([
            {
              ExpirationInDays: 7,
              AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
              Status: 'Enabled',
            },
          ]),
        },
      },
    })
    template.resourceCountIs('Custom::S3AutoDeleteObjects', 1)
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      },
    })
  })

  it('creates the workgroup with enforced config and a scan cap', () => {
    template.resourceCountIs('AWS::Athena::WorkGroup', 1)
    template.hasResourceProperties('AWS::Athena::WorkGroup', {
      Name: 'shortlinks-example-com-stats',
      State: 'ENABLED',
      RecursiveDeleteOption: true,
      WorkGroupConfiguration: {
        EnforceWorkGroupConfiguration: true,
        BytesScannedCutoffPerQuery: 1073741824,
        PublishCloudWatchMetricsEnabled: true,
        EngineVersion: { SelectedEngineVersion: 'Athena engine version 3' },
        ResultConfiguration: {
          EncryptionConfiguration: { EncryptionOption: 'SSE_S3' },
        },
      },
    })
  })

  it('writes results under the results prefix of the bucket', () => {
    const bucketId = stack.getLogicalId(store.resultsBucket.node.defaultChild as cdk.CfnElement)
    template.hasResourceProperties('AWS::Athena::WorkGroup', {
      WorkGroupConfiguration: {
        ResultConfiguration: {
          OutputLocation: { 'Fn::Join': ['', ['s3://', { Ref: bucketId }, '/results/']] },
        },
      },
    })
  })

  it('exposes the workgroup name and ARN', () => {
    expect(store.workgroupName).toBe('shortlinks-example-com-stats')
    expect(JSON.stringify(stack.resolve(store.workgroupArn))).toContain(
      'athena:eu-west-1:111111111111:workgroup/shortlinks-example-com-stats',
    )
  })
})
