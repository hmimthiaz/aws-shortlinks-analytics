import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as lambdaNode from 'aws-cdk-lib/aws-lambda-nodejs'
import * as logs from 'aws-cdk-lib/aws-logs'
import { Construct } from 'constructs'
import { alertEmail, type DeployConfig } from '../config/schema.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { INDEX_NAME } from '../src/shared/table-keys.js'
import { blockedCodesHooks } from './blocked-codes-bundling.js'
import { sendMailStatement } from './mail-identity.js'
import { siteHosts, siteNames } from './naming.js'
import { acknowledge, NODE_LTS_RUNTIME } from './nag.js'

const packageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string }

const DATA_PARTITIONS = [
  'LINK#*',
  'MEMBER#*',
  'MCPGRANT#*',
  'MCPCODE#*',
  'BLOCK#*',
  'COUNT#*',
  'BLOCKLIST',
]
const INDEX_PARTITIONS = ['OWNER#*', 'MCPGRANTS#*']

const leadingKeys = (partitions: string[]) => ({
  'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': partitions },
})

export interface McpFunctionProps {
  config: DeployConfig
  mcpTable: dynamodb.ITable
  blockedCodesFile: string
}

export class McpFunction extends Construct {
  readonly fn: lambdaNode.NodejsFunction
  readonly url: lambda.FunctionUrl
  readonly role: iam.Role

  constructor(scope: Construct, id: string, props: McpFunctionProps) {
    super(scope, id)
    const { config, mcpTable, blockedCodesFile } = props
    const names = siteNames(config.stackSlug)
    const functionName = names.mcpFunction
    const stack = cdk.Stack.of(this)
    const hosts = siteHosts(config.domain, config.subdomains)
    const linkTable = dynamodb.Table.fromTableName(this, 'Links', names.table)
    const statsTable = dynamodb.Table.fromTableName(this, 'Stats', names.statsTable)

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
      entry: fileURLToPath(new URL('../functions/mcp/handler.ts', import.meta.url)),
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(config.mcpFunctionTimeoutSeconds),
      reservedConcurrentExecutions: config.mcpPaused ? 0 : config.mcpReservedConcurrency,
      logGroup,
      role: this.role,
      environment: {
        SETTINGS: JSON.stringify(settingsFromConfig(config, hosts)),
        TABLE_NAME: linkTable.tableName,
        STATS_TABLE_NAME: statsTable.tableName,
        MCP_TABLE_NAME: mcpTable.tableName,
        FETCHER_FUNCTION: names.fetcherFunction,
        WEB_RISK_SECRET: names.webRiskSecret,
        MCP_ORIGIN_SECRET: names.mcpOriginSecret,
        MCP_TOKEN_SECRET: names.mcpTokenSecret,
        MAIL_CONFIG_SET: names.mailConfigSet,
        ALERT_EMAIL: alertEmail(config),
        MCP_SERVER_VERSION: packageJson.version,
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
    this.fn.addToRolePolicy(sendMailStatement(this, config))
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'dynamodb:GetItem',
          'dynamodb:PutItem',
          'dynamodb:UpdateItem',
          'dynamodb:DeleteItem',
          'dynamodb:Query',
          'dynamodb:ConditionCheckItem',
        ],
        resources: [linkTable.tableArn],
        conditions: leadingKeys(DATA_PARTITIONS),
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${linkTable.tableArn}/index/${INDEX_NAME}`],
        conditions: leadingKeys(INDEX_PARTITIONS),
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [statsTable.tableArn],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'],
        resources: [mcpTable.tableArn],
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
        ],
      }),
    )
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['secretsmanager:GetSecretValue'],
        resources: [names.webRiskSecret, names.mcpOriginSecret, names.mcpTokenSecret].map(
          (secret) =>
            stack.formatArn({
              service: 'secretsmanager',
              resource: 'secret',
              resourceName: `${secret}-??????`,
              arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
            }),
        ),
      }),
    )

    this.url = this.fn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE })
  }
}
