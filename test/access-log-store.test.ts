import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { accessLogColumns } from '../lib/access-log-fields.js'
import { AccessLogStore } from '../lib/access-log-store.js'
import { testApp } from './helpers/app.js'

interface GlueTable {
  DependsOn: string[]
  Properties: {
    DatabaseName: string
    TableInput: {
      Name: string
      TableType: string
      PartitionKeys: { Name: string; Type: string }[]
      Parameters: Record<string, unknown>
      StorageDescriptor: {
        Columns: { Name: string; Type: string }[]
        SerdeInfo: { SerializationLibrary: string }
      }
    }
  }
}

describe('AccessLogStore', () => {
  let template: Template

  beforeAll(() => {
    const stack = new cdk.Stack(testApp(), 'Test', {
      env: { account: '111111111111', region: 'eu-west-1' },
    })
    new AccessLogStore(stack, 'Store', { config: loadConfig('test/fixtures/deploy.json') })
    template = Template.fromStack(stack)
  })

  it('creates a private encrypted bucket that is retained', () => {
    template.resourceCountIs('AWS::S3::Bucket', 1)
    template.hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'RetainExceptOnCreate',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true,
          BlockPublicPolicy: true,
          IgnorePublicAcls: true,
          RestrictPublicBuckets: true,
        },
        BucketEncryption: {
          ServerSideEncryptionConfiguration: [
            { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
          ],
        },
      },
    })
  })

  it('expires objects after 396 days', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: [
          {
            Status: 'Enabled',
            ExpirationInDays: 396,
            AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
          },
        ],
      },
    })
  })

  it('denies insecure transport and has no auto-delete', () => {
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
    template.resourceCountIs('Custom::S3AutoDeleteObjects', 0)
  })

  it('creates the Glue database', () => {
    template.hasResourceProperties('AWS::Glue::Database', {
      CatalogId: '111111111111',
      DatabaseInput: { Name: 'shortlinks_example_com' },
    })
  })

  it('creates the Glue table with projection parameters', () => {
    const tables = template.findResources('AWS::Glue::Table') as Record<string, GlueTable>
    const [table] = Object.values(tables)
    expect(Object.keys(tables)).toHaveLength(1)
    const { Properties: props, DependsOn } = table!
    const dbId = Object.keys(template.findResources('AWS::Glue::Database'))[0]!
    expect(DependsOn).toContain(dbId)
    expect(props.DatabaseName).toBe('shortlinks_example_com')
    expect(props.TableInput.Name).toBe('redirect_access')
    expect(props.TableInput.TableType).toBe('EXTERNAL_TABLE')
    expect(props.TableInput.PartitionKeys).toEqual([{ Name: 'dt', Type: 'string' }])
    expect(props.TableInput.StorageDescriptor.Columns).toEqual(
      accessLogColumns().map(({ name, type }) => ({ Name: name, Type: type })),
    )
    expect(props.TableInput.StorageDescriptor.SerdeInfo.SerializationLibrary).toBe(
      'org.apache.hadoop.hive.ql.io.parquet.serde.ParquetHiveSerDe',
    )
    const params = props.TableInput.Parameters
    expect(params).toMatchObject({
      classification: 'parquet',
      EXTERNAL: 'TRUE',
      'projection.enabled': 'true',
      'projection.dt.type': 'date',
      'projection.dt.format': 'yyyy-MM-dd-HH',
      'projection.dt.range': 'NOW-14MONTHS,NOW',
      'projection.dt.interval': '1',
      'projection.dt.interval.unit': 'HOURS',
    })
    expect(JSON.stringify(params['storage.location.template'])).toContain('/access/dt=${dt}/')
  })
})
