import * as cdk from 'aws-cdk-lib'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { siteNames } from './naming.js'
import { acknowledge } from './nag.js'

export interface McpTableProps {
  config: DeployConfig
}

export class McpTable extends Construct {
  readonly table: dynamodb.ITable

  constructor(scope: Construct, id: string, props: McpTableProps) {
    super(scope, id)
    const { config } = props

    // The read and write maximums are best-effort targets set by AWS, not guarantees.
    const table = new dynamodb.Table(this, 'Table', {
      tableName: siteNames(config.stackSlug).mcpTable,
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      maxReadRequestUnits: config.mcpTableMaxReadsPerSecond,
      maxWriteRequestUnits: config.mcpTableMaxWritesPerSecond,
      timeToLiveAttribute: 'ttl',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })
    acknowledge(table, {
      rule: 'DDB3',
      reason: 'Counters, sign-in items and app registrations; all expire by TTL.',
    })
    this.table = table
  }
}
