import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as lambdaNode from 'aws-cdk-lib/aws-lambda-nodejs'
import * as logs from 'aws-cdk-lib/aws-logs'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { siteNames } from './naming.js'
import { RESULTS_PREFIX, type StatsStore } from './stats-store.js'
import {
  acknowledge,
  arnWildcard,
  BASIC_EXECUTION_ROLE,
  GSI_GRANT,
  NODE_LTS_RUNTIME,
} from './nag.js'

export interface StatsFunctionsProps {
  config: DeployConfig
  store: StatsStore
  linkTable: dynamodb.ITable
}

interface FunctionSpec {
  id: string
  functionName: string
  entry: string
  memorySize: number
  timeout: cdk.Duration
  environment: Record<string, string>
}

export class StatsFunctions extends Construct {
  readonly plan: lambdaNode.NodejsFunction
  readonly writeTotals: lambdaNode.NodejsFunction

  constructor(scope: Construct, id: string, props: StatsFunctionsProps) {
    super(scope, id)
    const { config, store, linkTable } = props
    const names = siteNames(config.domain)

    this.plan = this.createFunction({
      id: 'Plan',
      functionName: names.statsPlanFunction,
      entry: 'plan.ts',
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      environment: {
        TIME_ZONE: config.timeZone,
        GLUE_DATABASE: names.glueDatabase,
        ACCESS_LOG_TABLE: names.accessLogTable,
      },
    })

    this.writeTotals = this.createFunction({
      id: 'WriteTotals',
      functionName: names.statsWriteFunction,
      entry: 'write-totals.ts',
      memorySize: 512,
      timeout: cdk.Duration.minutes(5),
      environment: {
        TABLE_NAME: store.statsTable.tableName,
        LINK_TABLE_NAME: linkTable.tableName,
      },
    })

    store.statsTable.grant(this.writeTotals, 'dynamodb:PutItem')
    linkTable.grant(this.writeTotals, 'dynamodb:ConditionCheckItem', 'dynamodb:UpdateItem')
    this.writeTotals.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['athena:GetQueryResults'],
        resources: [store.workgroupArn],
      }),
    )
    this.writeTotals.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject'],
        resources: [`${store.resultsBucket.bucketArn}/${RESULTS_PREFIX}*`],
      }),
    )
    acknowledge(this.plan, NODE_LTS_RUNTIME, BASIC_EXECUTION_ROLE)
    acknowledge(
      this.writeTotals,
      NODE_LTS_RUNTIME,
      BASIC_EXECUTION_ROLE,
      { rule: arnWildcard(linkTable, '/index/*'), reason: GSI_GRANT },
      {
        rule: arnWildcard(store.resultsBucket, `/${RESULTS_PREFIX}*`),
        reason: 'Scoped to the query results prefix of our own bucket.',
      },
    )
  }

  private createFunction(spec: FunctionSpec): lambdaNode.NodejsFunction {
    const logGroup = new logs.LogGroup(this, `${spec.id}Logs`, {
      logGroupName: `/aws/lambda/${spec.functionName}`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })

    return new lambdaNode.NodejsFunction(this, spec.id, {
      functionName: spec.functionName,
      entry: fileURLToPath(new URL(`../functions/stats/${spec.entry}`, import.meta.url)),
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: spec.memorySize,
      timeout: spec.timeout,
      logGroup,
      environment: spec.environment,
      bundling: {
        format: lambdaNode.OutputFormat.ESM,
        minify: true,
        sourceMap: false,
        externalModules: [],
        mainFields: ['module', 'main'],
        banner:
          "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
      },
    })
  }
}
