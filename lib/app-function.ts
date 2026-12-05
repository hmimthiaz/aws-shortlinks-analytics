import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as lambdaNode from 'aws-cdk-lib/aws-lambda-nodejs'
import * as logs from 'aws-cdk-lib/aws-logs'
import { Construct } from 'constructs'
import { alertEmail, type DeployConfig } from '../config/schema.js'
import { PENDING_PREFIX } from '../src/shared/mcp-table-keys.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { ALL_LINKS_INDEX, INDEX_NAME } from '../src/shared/table-keys.js'
import { blockedCodesHooks } from './blocked-codes-bundling.js'
import { sendMailStatement } from './mail-identity.js'
import { siteHosts, siteNames } from './naming.js'
import { acknowledge, NODE_LTS_RUNTIME } from './nag.js'

export interface AppFunctionProps {
  config: DeployConfig
  linkTable: dynamodb.ITable
  statsTable: dynamodb.ITable
  userPoolId: string
  userPoolClientId: string
  blockedCodesFile: string
}

export class AppFunction extends Construct {
  readonly fn: lambdaNode.NodejsFunction
  readonly url: lambda.FunctionUrl
  readonly role: iam.Role

  constructor(scope: Construct, id: string, props: AppFunctionProps) {
    super(scope, id)
    const { config, linkTable, statsTable, userPoolId, userPoolClientId, blockedCodesFile } = props
    const names = siteNames(config.stackSlug)
    const functionName = names.appFunction
    const stack = cdk.Stack.of(this)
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
      entry: fileURLToPath(new URL('../functions/app/handler.ts', import.meta.url)),
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(config.limits.appFunctionTimeoutSeconds),
      ...(typeof config.limits.appReservedConcurrency === 'number'
        ? { reservedConcurrentExecutions: config.limits.appReservedConcurrency }
        : {}),
      logGroup,
      role: this.role,
      environment: {
        TABLE_NAME: linkTable.tableName,
        STATS_TABLE_NAME: statsTable.tableName,
        TIME_ZONE: config.timeZone,
        DOMAIN: config.domain,
        ADMIN_EMAIL: config.adminEmail,
        ADMIN_GOOGLE_SUB: config.adminGoogleSub,
        USER_POOL_ID: userPoolId,
        USER_POOL_CLIENT_ID: userPoolClientId,
        APP_ORIGIN: `https://${hosts.app}`,
        AUTH_ORIGIN: `https://${hosts.auth}`,
        SETTINGS: JSON.stringify(settingsFromConfig(config, hosts)),
        FETCHER_FUNCTION: names.fetcherFunction,
        JOBS_FUNCTION: names.jobsFunction,
        WEB_RISK_SECRET: names.webRiskSecret,
        MAIL_CONFIG_SET: siteNames(config.stackSlug).mailConfigSet,
        ALERT_EMAIL: alertEmail(config),
        ...(config.mcpEnabled ? { MCP_TABLE_NAME: names.mcpTable } : {}),
        ...(config.recaptcha ? { RECAPTCHA_SECRET: names.recaptchaSecret } : {}),
      },
      bundling: {
        format: lambdaNode.OutputFormat.ESM,
        minify: true,
        sourceMap: false,
        externalModules: [],
        mainFields: ['module', 'main'],
        banner:
          "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
        commandHooks: blockedCodesHooks(blockedCodesFile),
      },
    })

    acknowledge(this.fn, NODE_LTS_RUNTIME)
    this.fn.addToRolePolicy(sendMailStatement(this, config, { raw: true }))
    linkTable.grant(
      this.fn,
      'dynamodb:GetItem',
      'dynamodb:BatchGetItem',
      'dynamodb:PutItem',
      'dynamodb:UpdateItem',
    )
    statsTable.grant(this.fn, 'dynamodb:Query')
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query', 'dynamodb:DeleteItem'],
        resources: [linkTable.tableArn],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:ConditionCheckItem'],
        resources: [linkTable.tableArn],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${linkTable.tableArn}/index/${INDEX_NAME}`],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${linkTable.tableArn}/index/${ALL_LINKS_INDEX}`],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['lambda:InvokeFunction'],
        resources: [
          stack.formatArn({
            service: 'lambda',
            resource: 'function',
            resourceName: names.fetcherFunction,
            arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
          }),
          stack.formatArn({
            service: 'lambda',
            resource: 'function',
            resourceName: names.jobsFunction,
            arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
          }),
        ],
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
          ...(config.recaptcha
            ? [
                stack.formatArn({
                  service: 'secretsmanager',
                  resource: 'secret',
                  resourceName: `${names.recaptchaSecret}-??????`,
                  arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
                }),
              ]
            : []),
        ],
      }),
    )

    if (config.mcpEnabled) {
      this.role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['dynamodb:GetItem', 'dynamodb:DeleteItem'],
          resources: [
            stack.formatArn({
              service: 'dynamodb',
              resource: 'table',
              resourceName: names.mcpTable,
            }),
          ],
          conditions: {
            'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [`${PENDING_PREFIX}*`] },
          },
        }),
      )
    }

    this.url = this.fn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM })
  }
}
