import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as sns from 'aws-cdk-lib/aws-sns'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { AccessLogStore } from '../lib/access-log-store.js'
import { StatsFunctions } from '../lib/stats-functions.js'
import { StatsPipeline } from '../lib/stats-pipeline.js'
import { StatsStore } from '../lib/stats-store.js'
import { testApp } from './helpers/app.js'

type Json = Record<string, unknown>
type Resources = Record<string, { Properties: Json; DependsOn?: string[] }>

interface Retrier {
  ErrorEquals: string[]
  IntervalSeconds?: number
  MaxAttempts?: number
  BackoffRate?: number
}

interface State {
  Type: string
  Resource?: string
  Parameters?: Json
  ResultPath?: string | null
  Next?: string
  Retry?: Retrier[]
  ItemsPath?: string
  MaxConcurrency?: number
  TimeoutSeconds?: number
  ItemProcessor?: { StartAt: string; States: Record<string, State> }
}

interface Definition {
  StartAt: string
  States: Record<string, State>
}

interface Pair {
  action: string
  resource: string
}

const NAME = 'shortlinks-example-com-stats'
const THROTTLED: Retrier = {
  ErrorEquals: ['Lambda.TooManyRequestsException'],
  IntervalSeconds: 2,
  MaxAttempts: 6,
  BackoffRate: 2,
}
const WORKGROUP_ACTIONS = [
  'athena:StartQueryExecution',
  'athena:StopQueryExecution',
  'athena:GetQueryExecution',
  'athena:GetQueryResults',
  'athena:GetWorkGroup',
  'athena:BatchGetQueryExecution',
  'athena:ListQueryExecutions',
]
const LOG_DELIVERY_ACTIONS = [
  'logs:CreateLogDelivery',
  'logs:GetLogDelivery',
  'logs:UpdateLogDelivery',
  'logs:DeleteLogDelivery',
  'logs:ListLogDeliveries',
  'logs:PutResourcePolicy',
  'logs:DescribeResourcePolicies',
  'logs:DescribeLogGroups',
]

function flatten(resource: unknown): string {
  if (typeof resource === 'string') return resource
  const join = (resource as { 'Fn::Join'?: [string, unknown[]] })['Fn::Join']
  if (join) return join[1].map((part) => (typeof part === 'string' ? part : 'TOKEN')).join(join[0])
  return 'TOKEN'
}

function retryFor(state: State, error: string): Retrier | undefined {
  return state.Retry?.find((r) => r.ErrorEquals.length === 1 && r.ErrorEquals[0] === error)
}

describe('StatsPipeline', () => {
  let template: Template
  let machine: { Properties: Json; DependsOn?: string[] }
  let definition: Definition
  let pairs: Pair[]
  let machineId: string
  let topicId: string

  beforeAll(() => {
    const stack = new cdk.Stack(testApp(), 'Test', {
      env: { account: '111111111111', region: 'eu-west-1' },
    })
    const config = loadConfig('test/fixtures/deploy.json')
    const accessLogs = new AccessLogStore(stack, 'AccessLogs', { config })
    const store = new StatsStore(stack, 'Stats', { config })
    const functions = new StatsFunctions(stack, 'Functions', {
      config,
      store,
      linkTable: dynamodb.Table.fromTableName(stack, 'Links', 'shortlinks-example-com-data'),
    })
    const alerts = new sns.Topic(stack, 'Alerts')
    new StatsPipeline(stack, 'Pipeline', { config, store, functions, accessLogs, alerts })
    template = Template.fromStack(stack)

    const machines = Object.entries(
      template.findResources('AWS::StepFunctions::StateMachine') as Resources,
    )
    expect(machines).toHaveLength(1)
    machineId = (machines[0] as [string, Resources[string]])[0]
    machine = (machines[0] as [string, Resources[string]])[1]
    topicId = Object.keys(template.findResources('AWS::SNS::Topic'))[0] as string

    const join = (machine.Properties.DefinitionString as { 'Fn::Join': [string, unknown[]] })[
      'Fn::Join'
    ][1]
    definition = JSON.parse(
      join.map((part) => (typeof part === 'string' ? part : 'TOKEN')).join(''),
    ) as Definition

    const roleId = (machine.Properties.RoleArn as { 'Fn::GetAtt': string[] })['Fn::GetAtt'][0]
    pairs = []
    for (const policy of Object.values(template.findResources('AWS::IAM::Policy') as Resources)) {
      const roles = policy.Properties.Roles as Array<{ Ref: string }>
      if (!roles.some((r) => r.Ref === roleId)) continue
      const doc = policy.Properties.PolicyDocument as { Statement: Json[] }
      for (const st of doc.Statement) {
        const actions = ([] as string[]).concat(st.Action as string | string[])
        const resources = ([] as unknown[]).concat(st.Resource)
        for (const action of actions) {
          for (const resource of resources) {
            pairs.push({
              action,
              resource: flatten(resource),
            })
          }
        }
      }
    }
  })

  function state(name: string): State {
    const top = definition.States[name]
    if (top) return top
    const nested = definition.States.Days?.ItemProcessor?.States[name]
    expect(nested).toBeDefined()
    return nested as State
  }

  function resourcesOf(action: string): string[] {
    return pairs.filter((p) => p.action === action).map((p) => p.resource)
  }

  it('names the state machine and starts with Plan', () => {
    expect(machine.Properties.StateMachineName).toBe(NAME)
    expect(definition.StartAt).toBe('Plan')
    expect(state('Plan').ResultPath).toBe('$.plan')
    expect(state('Plan').Next).toBe('Days')
  })

  it('retries Lambda throttling on both Lambda steps', () => {
    expect(retryFor(state('Plan'), 'Lambda.TooManyRequestsException')).toEqual(THROTTLED)
    expect(retryFor(state('Write'), 'Lambda.TooManyRequestsException')).toEqual(THROTTLED)
  })

  it('maps over the planned days one at a time', () => {
    const days = state('Days')
    expect(days.Type).toBe('Map')
    expect(days.ItemsPath).toBe('$.plan.days')
    expect(days.MaxConcurrency).toBe(1)
    expect(days.ResultPath).toBeNull()
    expect(days.ItemProcessor?.StartAt).toBe('Count')
  })

  it('runs the count query through the Athena sync integration', () => {
    const count = state('Count')
    expect(count.Resource).toBe('arn:TOKEN:states:::athena:startQueryExecution.sync')
    expect(count.Parameters).toEqual({ 'QueryString.$': '$.sql', WorkGroup: NAME })
    expect(count.TimeoutSeconds).toBe(1800)
    expect(count.ResultPath).toBe('$.query')
    expect(count.Retry).toEqual([
      {
        ErrorEquals: ['Athena.TooManyRequestsException'],
        IntervalSeconds: 30,
        MaxAttempts: 4,
        BackoffRate: 2,
      },
    ])
    expect(count.Next).toBe('Write')
  })

  it('writes totals with the date and query id', () => {
    const write = state('Write')
    expect(write.Parameters).toEqual({
      'date.$': '$.date',
      'queryExecutionId.$': '$.query.queryExecutionId',
    })
    expect(write.ResultPath).toBeNull()
    expect(retryFor(write, 'UnprocessedItemsError')).toEqual({
      ErrorEquals: ['UnprocessedItemsError'],
      IntervalSeconds: 30,
      MaxAttempts: 2,
      BackoffRate: 2,
    })
  })

  it('grants exactly the actions the run needs', () => {
    expect(new Set(pairs.map((p) => p.action))).toEqual(
      new Set([
        ...WORKGROUP_ACTIONS,
        'athena:GetDataCatalog',
        'glue:GetDatabase',
        'glue:GetTable',
        'glue:GetPartition',
        'glue:GetPartitions',
        's3:GetBucketLocation',
        's3:ListBucket',
        's3:ListBucketMultipartUploads',
        's3:GetObject',
        's3:PutObject',
        's3:AbortMultipartUpload',
        's3:ListMultipartUploadParts',
        'lambda:InvokeFunction',
        ...LOG_DELIVERY_ACTIONS,
      ]),
    )
  })

  it('scopes the role to named resources', () => {
    for (const action of WORKGROUP_ACTIONS) {
      const resources = resourcesOf(action)
      expect(resources.length).toBeGreaterThan(0)
      for (const r of resources) expect(r).toContain(`workgroup/${NAME}`)
    }
    expect(pairs.filter((p) => p.action.startsWith('dynamodb:'))).toEqual([])
    const unscoped = pairs.filter((p) => p.resource === '*').map((p) => p.action)
    expect(new Set(unscoped)).toEqual(new Set(LOG_DELIVERY_ACTIONS))
    const forbidden = [
      /^s3:CreateBucket$/,
      /^s3:Delete/,
      /^glue:Create/,
      /^glue:Delete/,
      /^glue:Update/,
      /^lakeformation:/,
    ]
    expect(pairs.filter((p) => forbidden.some((re) => re.test(p.action)))).toEqual([])

    const glueTable = resourcesOf('glue:GetTable')
    expect(glueTable.some((r) => r.includes(':catalog'))).toBe(true)
    expect(glueTable.some((r) => r.includes('database/shortlinks_example_com'))).toBe(true)
    expect(glueTable.some((r) => r.includes('table/shortlinks_example_com/redirect_access'))).toBe(
      true,
    )
    const put = resourcesOf('s3:PutObject')
    expect(put.length).toBeGreaterThan(0)
    for (const r of put) expect(r.endsWith('/results/*')).toBe(true)
  })

  it('logs every state transition, without execution data, to its own log group kept one month', () => {
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/aws/vendedlogs/states/shortlinks-example-com-stats',
      RetentionInDays: 30,
    })
    const logging = machine.Properties.LoggingConfiguration as {
      Level: string
      IncludeExecutionData?: boolean
    }
    expect(logging.Level).toBe('ALL')
    expect(logging.IncludeExecutionData ?? false).toBe(false)
  })

  it('depends on the Athena workgroup', () => {
    const workgroups = Object.keys(template.findResources('AWS::Athena::WorkGroup'))
    expect(workgroups).toHaveLength(1)
    expect(machine.DependsOn).toContain(workgroups[0])
  })

  it('starts the state machine on two schedules in the configured zone', () => {
    template.resourceCountIs('AWS::Scheduler::Schedule', 2)
    const retry = { MaximumEventAgeInSeconds: 3600, MaximumRetryAttempts: 3 }
    template.hasResourceProperties('AWS::Scheduler::Schedule', {
      Name: 'shortlinks-example-com-stats-full',
      ScheduleExpression: 'cron(15 2 * * ? *)',
      ScheduleExpressionTimezone: 'Asia/Dubai',
      FlexibleTimeWindow: { Mode: 'OFF' },
      Target: {
        Arn: { Ref: machineId },
        Input: '{"mode":"full"}',
        RetryPolicy: retry,
      },
    })
    template.hasResourceProperties('AWS::Scheduler::Schedule', {
      Name: 'shortlinks-example-com-stats-short',
      ScheduleExpression: 'cron(15 8,14,20 * * ? *)',
      ScheduleExpressionTimezone: 'Asia/Dubai',
      FlexibleTimeWindow: { Mode: 'OFF' },
      Target: {
        Arn: { Ref: machineId },
        Input: '{"mode":"short"}',
        RetryPolicy: retry,
      },
    })
  })

  it('lets the scheduler role only start the state machine', () => {
    const schedules = Object.values(template.findResources('AWS::Scheduler::Schedule') as Resources)
    const roleId = (
      (schedules[0] as Resources[string]).Properties.Target as {
        RoleArn: { 'Fn::GetAtt': string[] }
      }
    ).RoleArn['Fn::GetAtt'][0]
    const statements: Json[] = []
    for (const policy of Object.values(template.findResources('AWS::IAM::Policy') as Resources)) {
      const roles = policy.Properties.Roles as Array<{ Ref: string }>
      if (!roles.some((r) => r.Ref === roleId)) continue
      statements.push(...(policy.Properties.PolicyDocument as { Statement: Json[] }).Statement)
    }
    expect(statements).toHaveLength(1)
    expect(([] as unknown[]).concat(statements[0]?.Action)).toEqual(['states:StartExecution'])
    expect(statements[0]?.Resource).toEqual({ Ref: machineId })
  })

  it('alarms when an execution fails', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'shortlinks-example-com-stats-failed',
      Namespace: 'AWS/States',
      MetricName: 'ExecutionsFailed',
      Statistic: 'Sum',
      Period: 300,
      Threshold: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      TreatMissingData: 'notBreaching',
      AlarmActions: [{ Ref: topicId }],
    })
  })

  it('alarms when a day passes without a successful execution', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'shortlinks-example-com-stats-stalled',
      Namespace: 'AWS/States',
      MetricName: 'ExecutionsSucceeded',
      Dimensions: [{ Name: 'StateMachineArn', Value: { Ref: machineId } }],
      Statistic: 'Sum',
      Period: 86400,
      EvaluationPeriods: 1,
      Threshold: 1,
      ComparisonOperator: 'LessThanThreshold',
      TreatMissingData: 'breaching',
      AlarmActions: [{ Ref: topicId }],
    })
  })
})
