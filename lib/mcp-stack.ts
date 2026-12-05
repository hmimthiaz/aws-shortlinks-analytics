import * as cdk from 'aws-cdk-lib'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions'
import * as sns from 'aws-cdk-lib/aws-sns'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import type { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { McpDistribution } from './mcp-distribution.js'
import type { McpEdgeRefs } from './mcp-edge-stack.js'
import { McpFunction } from './mcp-function.js'
import { McpTable } from './mcp-table.js'
import { siteNames } from './naming.js'

export interface McpStackProps extends cdk.StackProps {
  config: DeployConfig
  edge: McpEdgeRefs
  blockedCodesFile: string
}

export class McpStack extends cdk.Stack {
  readonly table: McpTable
  readonly fn: McpFunction
  readonly cdn: McpDistribution

  constructor(scope: Construct, id: string, props: McpStackProps) {
    super(scope, id, { ...props, crossRegionReferences: props.edge.kind === 'direct' })
    const { config, edge, blockedCodesFile } = props
    const names = siteNames(config.stackSlug)

    const certificateArn =
      edge.kind === 'direct'
        ? edge.certificateArn
        : ssm.StringParameter.valueForStringParameter(
            this,
            `${names.mcpEdgeParameters}/certificate-arn`,
          )
    const webAclArn =
      edge.kind === 'direct'
        ? edge.webAclArn
        : ssm.StringParameter.valueForStringParameter(
            this,
            `${names.mcpEdgeParameters}/web-acl-arn`,
          )
    const certificate = acm.Certificate.fromCertificateArn(this, 'Certificate', certificateArn)

    this.table = new McpTable(this, 'Table', { config })
    this.fn = new McpFunction(this, 'Function', {
      config,
      mcpTable: this.table.table,
      blockedCodesFile,
    })
    this.cdn = new McpDistribution(this, 'Distribution', {
      config,
      fn: this.fn,
      certificate,
      webAclArn,
    })

    new cloudwatch.Alarm(this, 'InvocationsAlarm', {
      alarmName: names.mcpInvocationsAlarm,
      metric: this.fn.fn.metricInvocations({
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: config.mcpInvocationsAlarmPer5Min,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(
      new actions.SnsAction(
        sns.Topic.fromTopicArn(
          this,
          'Alerts',
          this.formatArn({ service: 'sns', resource: names.alertsTopic }),
        ),
      ),
    )

    cdk.Tags.of(this).add('component', 'mcp')

    new cdk.CfnOutput(this, 'McpDistributionId', {
      value: this.cdn.distribution.distributionId,
    })
  }
}
