import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { accessLogColumnMappings } from '../lib/access-log-fields.js'
import { AccessLogStore } from '../lib/access-log-store.js'
import { AccessLogStream } from '../lib/access-log-stream.js'
import { testApp } from './helpers/app.js'

interface Processor {
  Type: string
  Parameters?: { ParameterName: string; ParameterValue: string }[]
}

interface S3Destination {
  Prefix: string
  ErrorOutputPrefix: string
  BufferingHints: { IntervalInSeconds: number; SizeInMBs: number }
  CloudWatchLoggingOptions: { Enabled: boolean }
  CompressionFormat?: string
  ProcessingConfiguration: { Enabled: boolean; Processors: Processor[] }
  DataFormatConversionConfiguration: {
    Enabled: boolean
    SchemaConfiguration: { DatabaseName: unknown; TableName: unknown }
    InputFormatConfiguration: {
      Deserializer: { OpenXJsonSerDe: { ColumnToJsonKeyMappings: Record<string, string> } }
    }
    OutputFormatConfiguration: { Serializer: { ParquetSerDe?: unknown } }
  }
}

interface Statement {
  Effect: string
  Action: string | string[]
  Resource: unknown
}

function actions(statement: Statement): string[] {
  return Array.isArray(statement.Action) ? statement.Action : [statement.Action]
}

describe('AccessLogStream', () => {
  let template: Template
  let dest: S3Destination
  let statements: Statement[]

  beforeAll(() => {
    const stack = new cdk.Stack(testApp(), 'Test', {
      env: { account: '111111111111', region: 'eu-west-1' },
    })
    const config = loadConfig('test/fixtures/deploy.json')
    const store = new AccessLogStore(stack, 'Store', { config })
    new AccessLogStream(stack, 'Stream', {
      store,
      streamName: 'shortlinks-example-com-access-logs',
      dataPrefix: 'access/',
      errorPrefix: 'errors/',
    })
    template = Template.fromStack(stack)

    const streams = template.findResources('AWS::KinesisFirehose::DeliveryStream') as Record<
      string,
      { Properties: { ExtendedS3DestinationConfiguration: S3Destination } }
    >
    dest = Object.values(streams)[0]!.Properties.ExtendedS3DestinationConfiguration
    const policies = template.findResources('AWS::IAM::Policy') as Record<
      string,
      { Properties: { PolicyDocument: { Statement: Statement[] } } }
    >
    statements = Object.values(policies).flatMap((p) => p.Properties.PolicyDocument.Statement)
  })

  it('creates a direct-put stream with the site name', () => {
    template.resourceCountIs('AWS::KinesisFirehose::DeliveryStream', 1)
    template.hasResourceProperties('AWS::KinesisFirehose::DeliveryStream', {
      DeliveryStreamName: 'shortlinks-example-com-access-logs',
      DeliveryStreamType: 'DirectPut',
    })
  })

  it('encrypts the stream with an AWS-owned key', () => {
    template.hasResourceProperties('AWS::KinesisFirehose::DeliveryStream', {
      DeliveryStreamEncryptionConfigurationInput: { KeyType: 'AWS_OWNED_CMK' },
    })
  })

  it('writes hourly UTC folders with buffering and error logging', () => {
    expect(dest.Prefix).toBe('access/dt=!{timestamp:yyyy-MM-dd-HH}/')
    expect(dest.ErrorOutputPrefix).toBe(
      'errors/!{firehose:error-output-type}/dt=!{timestamp:yyyy-MM-dd-HH}/',
    )
    expect(dest.BufferingHints).toEqual({ IntervalInSeconds: 900, SizeInMBs: 128 })
    expect(dest.CloudWatchLoggingOptions.Enabled).toBe(true)
    expect(dest.CompressionFormat ?? 'UNCOMPRESSED').toBe('UNCOMPRESSED')
  })

  it('decompresses then extracts CloudWatch Logs data messages', () => {
    const processors = dest.ProcessingConfiguration.Processors
    expect(processors.map((p) => p.Type)).toEqual(['Decompression', 'CloudWatchLogProcessing'])
    expect(processors[1]!.Parameters).toContainEqual({
      ParameterName: 'DataMessageExtraction',
      ParameterValue: 'true',
    })
  })

  it('converts JSON to Parquet with the Glue table schema', () => {
    const conversion = dest.DataFormatConversionConfiguration
    const tableId = Object.keys(template.findResources('AWS::Glue::Table'))[0]!
    expect(conversion.Enabled).toBe(true)
    expect(conversion.SchemaConfiguration.DatabaseName).toBe('shortlinks_example_com')
    expect(conversion.SchemaConfiguration.TableName).toEqual({ Ref: tableId })
    expect(
      conversion.InputFormatConfiguration.Deserializer.OpenXJsonSerDe.ColumnToJsonKeyMappings,
    ).toEqual(accessLogColumnMappings())
    expect(conversion.OutputFormatConfiguration.Serializer.ParquetSerDe).toBeDefined()
  })

  it('lets the stream role write to the bucket and read the Glue table', () => {
    const bucketId = Object.keys(template.findResources('AWS::S3::Bucket'))[0]!
    const put = statements.find((s) => s.Effect === 'Allow' && actions(s).includes('s3:PutObject'))
    expect(put).toBeDefined()
    expect(JSON.stringify(put!.Resource)).toContain(bucketId)
    const glue = statements.find(
      (s) => s.Effect === 'Allow' && actions(s).some((a) => a.startsWith('glue:GetTable')),
    )
    expect(glue).toBeDefined()
  })
})
