import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as lambdaNode from 'aws-cdk-lib/aws-lambda-nodejs'
import * as logs from 'aws-cdk-lib/aws-logs'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { siteNames } from './naming.js'
import { acknowledge, NODE_LTS_RUNTIME } from './nag.js'

export interface FetcherFunctionProps {
  config: DeployConfig
}

export class FetcherFunction extends Construct {
  readonly fn: lambdaNode.NodejsFunction
  readonly role: iam.Role

  constructor(scope: Construct, id: string, props: FetcherFunctionProps) {
    super(scope, id)
    const { config } = props
    const functionName = siteNames(config.stackSlug).fetcherFunction

    const logGroup = new logs.LogGroup(this, 'Logs', {
      logGroupName: `/aws/lambda/${functionName}`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })

    this.role = new iam.Role(this, 'Role', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
    })
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [(logGroup.node.defaultChild as logs.CfnLogGroup).attrArn],
      }),
    )

    this.fn = new lambdaNode.NodejsFunction(this, 'Function', {
      functionName,
      entry: fileURLToPath(new URL('../functions/fetcher/handler.ts', import.meta.url)),
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(config.limits.fetcherFunctionTimeoutSeconds),
      reservedConcurrentExecutions: config.limits.fetcherReservedConcurrency ?? undefined,
      logGroup,
      role: this.role,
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
    acknowledge(this.fn, NODE_LTS_RUNTIME)
  }
}
