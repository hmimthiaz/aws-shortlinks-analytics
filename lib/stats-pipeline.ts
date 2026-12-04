import * as cdk from 'aws-cdk-lib'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as scheduler from 'aws-cdk-lib/aws-scheduler'
import * as targets from 'aws-cdk-lib/aws-scheduler-targets'
import type * as sns from 'aws-cdk-lib/aws-sns'
import * as sfn from 'aws-cdk-lib/aws-stepfunctions'
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { ACCESS_LOG_PREFIX, type AccessLogStore } from './access-log-store.js'
import { FULL_RUN_HOUR, SHORT_RUN_HOURS, STATS_MINUTE } from '../src/shared/stats-schedule.js'
import { siteNames } from './naming.js'
import type { StatsFunctions } from './stats-functions.js'
import { RESULTS_PREFIX, type StatsStore } from './stats-store.js'
import { acknowledge, arnWildcard, FUNCTION_VERSIONS } from './nag.js'

export interface StatsPipelineProps {
  config: DeployConfig
  store: StatsStore
  functions: StatsFunctions
  accessLogs: AccessLogStore
  alerts: sns.ITopic
}

export class StatsPipeline extends Construct {
  readonly stateMachine: sfn.StateMachine

  constructor(scope: Construct, id: string, props: StatsPipelineProps) {
    super(scope, id)
    const { config, store, functions, accessLogs, alerts } = props
    const names = siteNames(config.stackSlug)
    const stack = cdk.Stack.of(this)

    const throttled = {
      errors: ['Lambda.TooManyRequestsException'],
      interval: cdk.Duration.seconds(2),
      maxAttempts: 6,
      backoffRate: 2,
    }
    const plan = new tasks.LambdaInvoke(this, 'Plan', {
      lambdaFunction: functions.plan,
      payloadResponseOnly: true,
      resultPath: '$.plan',
    }).addRetry(throttled)
    const count = new sfn.CustomState(this, 'Count', {
      stateJson: {
        Type: 'Task',
        Resource: `arn:${cdk.Aws.PARTITION}:states:::athena:startQueryExecution.sync`,
        Parameters: { 'QueryString.$': '$.sql', WorkGroup: store.workgroupName },
        TimeoutSeconds: 1800,
        ResultSelector: { 'queryExecutionId.$': '$.QueryExecution.QueryExecutionId' },
        ResultPath: '$.query',
      },
    }).addRetry({
      errors: ['Athena.TooManyRequestsException'],
      interval: cdk.Duration.seconds(30),
      maxAttempts: 4,
      backoffRate: 2,
    })
    const write = new tasks.LambdaInvoke(this, 'Write', {
      lambdaFunction: functions.writeTotals,
      payload: sfn.TaskInput.fromObject({
        'date.$': '$.date',
        'queryExecutionId.$': '$.query.queryExecutionId',
      }),
      payloadResponseOnly: true,
      resultPath: sfn.JsonPath.DISCARD,
    })
      .addRetry({
        errors: ['UnprocessedItemsError'],
        interval: cdk.Duration.seconds(30),
        maxAttempts: 2,
        backoffRate: 2,
      })
      .addRetry(throttled)
    const days = new sfn.Map(this, 'Days', {
      itemsPath: '$.plan.days',
      maxConcurrency: 1,
      resultPath: sfn.JsonPath.DISCARD,
    }).itemProcessor(count.next(write))

    this.stateMachine = new sfn.StateMachine(this, 'StateMachine', {
      stateMachineName: names.statsStateMachine,
      definitionBody: sfn.DefinitionBody.fromChainable(plan.next(days)),
      logs: {
        destination: new logs.LogGroup(this, 'Logs', {
          logGroupName: names.statsLogGroup,
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
        level: sfn.LogLevel.ALL,
        includeExecutionData: false,
      },
    })
    this.stateMachine.node.addDependency(store.workgroup)
    acknowledge(
      this.stateMachine,
      { rule: 'SF2', reason: 'Daily batch job; X-Ray tracing is not worth the cost.' },
      { rule: arnWildcard(functions.plan, ':*'), reason: FUNCTION_VERSIONS },
      { rule: arnWildcard(functions.writeTotals, ':*'), reason: FUNCTION_VERSIONS },
      {
        rule: arnWildcard(accessLogs.bucket, `/${ACCESS_LOG_PREFIX}*`),
        reason: 'Scoped to the redirect access-log prefix of our own bucket.',
      },
      {
        rule: arnWildcard(store.resultsBucket, `/${RESULTS_PREFIX}*`),
        reason: 'Scoped to the query results prefix of our own bucket.',
      },
      {
        rule: 'IAM5[Resource::*]',
        reason:
          'CloudWatch Logs delivery actions for Step Functions logging do not support resource-level permissions, so AWS requires them on *.',
      },
    )

    this.stateMachine.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          'athena:StartQueryExecution',
          'athena:StopQueryExecution',
          'athena:GetQueryExecution',
          'athena:GetQueryResults',
          'athena:GetWorkGroup',
          'athena:BatchGetQueryExecution',
          'athena:ListQueryExecutions',
        ],
        resources: [store.workgroupArn],
      }),
    )
    this.stateMachine.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['athena:GetDataCatalog'],
        resources: [
          stack.formatArn({
            service: 'athena',
            resource: 'datacatalog',
            resourceName: 'AwsDataCatalog',
          }),
        ],
      }),
    )
    this.stateMachine.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['glue:GetDatabase', 'glue:GetTable', 'glue:GetPartition', 'glue:GetPartitions'],
        resources: [
          stack.formatArn({ service: 'glue', resource: 'catalog' }),
          stack.formatArn({
            service: 'glue',
            resource: 'database',
            resourceName: names.glueDatabase,
          }),
          stack.formatArn({
            service: 'glue',
            resource: 'table',
            resourceName: `${names.glueDatabase}/${names.accessLogTable}`,
          }),
        ],
      }),
    )
    this.stateMachine.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetBucketLocation', 's3:ListBucket'],
        resources: [accessLogs.bucket.bucketArn],
      }),
    )
    this.stateMachine.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject'],
        resources: [`${accessLogs.bucket.bucketArn}/${ACCESS_LOG_PREFIX}*`],
      }),
    )
    this.stateMachine.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetBucketLocation', 's3:ListBucket', 's3:ListBucketMultipartUploads'],
        resources: [store.resultsBucket.bucketArn],
      }),
    )
    this.stateMachine.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          's3:GetObject',
          's3:PutObject',
          's3:AbortMultipartUpload',
          's3:ListMultipartUploadParts',
        ],
        resources: [`${store.resultsBucket.bucketArn}/${RESULTS_PREFIX}*`],
      }),
    )

    const timeZone = cdk.TimeZone.of(config.timeZone)
    const startTarget = (mode: 'full' | 'short') =>
      new targets.StepFunctionsStartExecution(this.stateMachine, {
        input: scheduler.ScheduleTargetInput.fromObject({ mode }),
        maxEventAge: cdk.Duration.hours(1),
        retryAttempts: 3,
      })
    new scheduler.Schedule(this, 'FullSchedule', {
      scheduleName: names.statsFullSchedule,
      schedule: scheduler.ScheduleExpression.cron({
        minute: String(STATS_MINUTE),
        hour: String(FULL_RUN_HOUR),
        timeZone,
      }),
      target: startTarget('full'),
    })
    new scheduler.Schedule(this, 'ShortSchedule', {
      scheduleName: names.statsShortSchedule,
      schedule: scheduler.ScheduleExpression.cron({
        minute: String(STATS_MINUTE),
        hour: SHORT_RUN_HOURS.join(','),
        timeZone,
      }),
      target: startTarget('short'),
    })

    new cloudwatch.Alarm(this, 'FailedAlarm', {
      alarmName: names.statsFailedAlarm,
      metric: this.stateMachine.metricFailed({
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new actions.SnsAction(alerts))
    new cloudwatch.Alarm(this, 'StalledAlarm', {
      alarmName: names.statsStalledAlarm,
      metric: this.stateMachine.metricSucceeded({
        statistic: 'Sum',
        period: cdk.Duration.days(1),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    }).addAlarmAction(new actions.SnsAction(alerts))
  }
}
