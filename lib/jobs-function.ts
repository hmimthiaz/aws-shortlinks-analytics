import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import type * as cognito from 'aws-cdk-lib/aws-cognito'
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as events from 'aws-cdk-lib/aws-events'
import * as eventTargets from 'aws-cdk-lib/aws-events-targets'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as lambdaNode from 'aws-cdk-lib/aws-lambda-nodejs'
import * as logs from 'aws-cdk-lib/aws-logs'
import { Construct } from 'constructs'
import { alertEmail, type DeployConfig } from '../config/schema.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { sendMailStatement } from './mail-identity.js'
import { siteHosts, siteNames } from './naming.js'
import { acknowledge, NODE_LTS_RUNTIME } from './nag.js'

export interface JobsFunctionProps {
  config: DeployConfig
  linkTable: dynamodb.ITable
  statsTable: dynamodb.ITable
  userPool: cognito.IUserPool
}

export class JobsFunction extends Construct {
  readonly fn: lambdaNode.NodejsFunction
  readonly role: iam.Role

  constructor(scope: Construct, id: string, props: JobsFunctionProps) {
    super(scope, id)
    const { config, linkTable, statsTable, userPool } = props
    const names = siteNames(config.stackSlug)
    const functionName = names.jobsFunction
    const hosts = siteHosts(config.domain, config.subdomains)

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
      entry: fileURLToPath(new URL('../functions/jobs/handler.ts', import.meta.url)),
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.minutes(15),
      logGroup,
      role: this.role,
      environment: {
        TABLE_NAME: linkTable.tableName,
        STATS_TABLE_NAME: statsTable.tableName,
        SETTINGS: JSON.stringify(settingsFromConfig(config, hosts)),
        USER_POOL_ID: userPool.userPoolId,
        ADMIN_GOOGLE_SUB: config.adminGoogleSub,
        MAIL_CONFIG_SET: names.mailConfigSet,
        ALERT_EMAIL: alertEmail(config),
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

    acknowledge(this.fn, NODE_LTS_RUNTIME)
    this.fn.addToRolePolicy(sendMailStatement(this, config))
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:Scan', 'dynamodb:UpdateItem'],
        resources: [linkTable.tableArn],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'dynamodb:PutItem',
          'dynamodb:DeleteItem',
          'dynamodb:ConditionCheckItem',
          'dynamodb:BatchWriteItem',
        ],
        resources: [linkTable.tableArn],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${linkTable.tableArn}/index/gsi1`],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query', 'dynamodb:BatchWriteItem'],
        resources: [statsTable.tableArn],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['cognito-idp:ListUsers', 'cognito-idp:AdminDeleteUser'],
        resources: [userPool.userPoolArn],
      }),
    )
    new events.Rule(this, 'MailEvents', {
      ruleName: names.mailEventsRule,
      eventPattern: {
        source: ['aws.ses'],
        detailType: ['Email Bounced'],
        detail: { mail: { tags: { 'ses:configuration-set': [names.mailConfigSet] } } },
      },
      targets: [new eventTargets.LambdaFunction(this.fn, { retryAttempts: 2 })],
    })
  }
}
