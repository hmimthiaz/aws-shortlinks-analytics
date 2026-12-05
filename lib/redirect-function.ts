import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as lambdaNode from 'aws-cdk-lib/aws-lambda-nodejs'
import * as logs from 'aws-cdk-lib/aws-logs'
import type * as s3 from 'aws-cdk-lib/aws-s3'
import { Construct } from 'constructs'
import { type DeployConfig, mcpPublic } from '../config/schema.js'
import { type LoadedSite, NEUTRAL_SITE } from '../config/site-load.js'
import { siteNames } from './naming.js'
import {
  acknowledge,
  arnWildcard,
  BASIC_EXECUTION_ROLE,
  GSI_GRANT,
  NODE_LTS_RUNTIME,
} from './nag.js'
import { pageLastmod } from './site/lastmod.js'

export interface RedirectFunctionProps {
  config: DeployConfig
  table: dynamodb.ITable
  siteBucket: s3.IBucket
  site?: LoadedSite
}

export class RedirectFunction extends Construct {
  readonly fn: lambdaNode.NodejsFunction
  readonly url: lambda.FunctionUrl

  constructor(scope: Construct, id: string, props: RedirectFunctionProps) {
    super(scope, id)
    const { config, table, siteBucket } = props
    const functionName = siteNames(config.stackSlug).redirectFunction

    const logGroup = new logs.LogGroup(this, 'Logs', {
      logGroupName: `/aws/lambda/${functionName}`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })

    this.fn = new lambdaNode.NodejsFunction(this, 'Function', {
      functionName,
      entry: fileURLToPath(new URL('../functions/redirect/handler.ts', import.meta.url)),
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(3),
      logGroup,
      ...(typeof config.limits.redirectReservedConcurrency === 'number'
        ? { reservedConcurrentExecutions: config.limits.redirectReservedConcurrency }
        : {}),
      environment: {
        TABLE_NAME: table.tableName,
        SITE_BUCKET: siteBucket.bucketName,
        SITE_DOMAIN: config.domain,
        SITE_LASTMOD: JSON.stringify(
          pageLastmod(props.site ?? NEUTRAL_SITE, { mcpPublished: mcpPublic(config) }),
        ),
        MCP_PUBLISHED: String(mcpPublic(config)),
        ALLOW_AI_TRAINING: String(config.allowAiTraining),
      },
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

    table.grant(this.fn, 'dynamodb:GetItem')
    this.fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject'],
        resources: [`${siteBucket.bucketArn}/site/*`],
      }),
    )

    acknowledge(
      this.fn,
      NODE_LTS_RUNTIME,
      BASIC_EXECUTION_ROLE,
      { rule: arnWildcard(table, '/index/*'), reason: GSI_GRANT },
      {
        rule: arnWildcard(siteBucket, '/site/*'),
        reason: 'Scoped to the site/ prefix of our own bucket.',
      },
    )

    this.url = this.fn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM })
  }
}
