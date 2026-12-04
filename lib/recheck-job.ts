import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions'
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as lambdaNode from 'aws-cdk-lib/aws-lambda-nodejs'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as scheduler from 'aws-cdk-lib/aws-scheduler'
import * as targets from 'aws-cdk-lib/aws-scheduler-targets'
import type * as sns from 'aws-cdk-lib/aws-sns'
import { Construct } from 'constructs'
import { alertEmail, type DeployConfig } from '../config/schema.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { sendMailStatement } from './mail-identity.js'
import { siteHosts, siteNames } from './naming.js'
import { acknowledge, arnWildcard, FUNCTION_VERSIONS, NODE_LTS_RUNTIME } from './nag.js'

export interface RecheckJobProps {
  config: DeployConfig
  table: dynamodb.ITable
  fetcher: lambda.IFunction
  alerts: sns.ITopic
}

export class RecheckJob extends Construct {
  readonly fn: lambdaNode.NodejsFunction
  readonly role: iam.Role

  constructor(scope: Construct, id: string, props: RecheckJobProps) {
    super(scope, id)
    const { config, table, fetcher, alerts } = props
    const names = siteNames(config.stackSlug)
    const functionName = names.recheckFunction
    const hosts = siteHosts(config.domain, config.subdomains)
    const stack = cdk.Stack.of(this)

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
      entry: fileURLToPath(new URL('../functions/recheck/handler.ts', import.meta.url)),
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.minutes(15),
      logGroup,
      role: this.role,
      environment: {
        TABLE_NAME: table.tableName,
        FETCHER_FUNCTION: names.fetcherFunction,
        WEB_RISK_SECRET: names.webRiskSecret,
        SETTINGS: JSON.stringify(settingsFromConfig(config, hosts)),
        MAIL_CONFIG_SET: siteNames(config.stackSlug).mailConfigSet,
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

    this.fn.addToRolePolicy(sendMailStatement(this, config))
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:Scan', 'dynamodb:UpdateItem'],
        resources: [table.tableArn],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['lambda:InvokeFunction'],
        resources: [fetcher.functionArn],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['secretsmanager:GetSecretValue'],
        resources: [
          stack.formatArn({
            service: 'secretsmanager',
            resource: 'secret',
            resourceName: `${names.webRiskSecret}-??????`,
            arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
          }),
        ],
      }),
    )

    const timeZone = cdk.TimeZone.of(config.timeZone)
    new scheduler.Schedule(this, 'Schedule', {
      scheduleName: names.recheckSchedule,
      schedule: scheduler.ScheduleExpression.cron({ minute: '45', hour: '2', timeZone }),
      target: new targets.LambdaInvoke(this.fn, {
        input: scheduler.ScheduleTargetInput.fromObject({}),
        maxEventAge: cdk.Duration.hours(1),
        retryAttempts: 3,
      }),
    })
    acknowledge(this.fn, NODE_LTS_RUNTIME)
    acknowledge(cdk.Stack.of(this), { rule: arnWildcard(this.fn, ':*'), reason: FUNCTION_VERSIONS })

    new cloudwatch.Alarm(this, 'FailedAlarm', {
      alarmName: names.recheckFailedAlarm,
      metric: this.fn.metricErrors({ statistic: 'Sum', period: cdk.Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new actions.SnsAction(alerts))
  }
}
