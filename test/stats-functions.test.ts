import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { StatsFunctions } from '../lib/stats-functions.js'
import { StatsStore } from '../lib/stats-store.js'
import { testApp } from './helpers/app.js'

type Json = Record<string, unknown>
type Resources = Record<string, { Properties: Json }>

const PLAN = 'shortlinks-example-com-stats-plan'
const WRITE = 'shortlinks-example-com-stats-write'

describe('StatsFunctions', () => {
  let template: Template
  let tableId: string

  beforeAll(() => {
    const stack = new cdk.Stack(testApp(), 'Test', {
      env: { account: '111111111111', region: 'eu-west-1' },
    })
    const config = loadConfig('test/fixtures/deploy.json')
    const store = new StatsStore(stack, 'Stats', { config })
    new StatsFunctions(stack, 'Functions', {
      config,
      store,
      linkTable: dynamodb.Table.fromTableName(stack, 'Links', 'shortlinks-example-com-data'),
    })
    template = Template.fromStack(stack)
    const tables = template.findResources('AWS::DynamoDB::Table', {
      Properties: { TableName: 'shortlinks-example-com-stats' },
    })
    expect(Object.keys(tables)).toHaveLength(1)
    tableId = Object.keys(tables)[0] as string
  })

  function fn(name: string): { id: string; props: Json } {
    const found = template.findResources('AWS::Lambda::Function', {
      Properties: { FunctionName: name },
    }) as Resources
    const entries = Object.entries(found)
    expect(entries).toHaveLength(1)
    const [id, res] = entries[0] as [string, { Properties: Json }]
    return { id, props: res.Properties }
  }

  function rolePolicyPairs(functionId: string): Array<{ action: string; resource: unknown }> {
    const fnRole = (fn2(functionId).Role as { 'Fn::GetAtt': string[] })['Fn::GetAtt'][0]
    const policies = template.findResources('AWS::IAM::Policy') as Resources
    const pairs: Array<{ action: string; resource: unknown }> = []
    for (const policy of Object.values(policies)) {
      const roles = policy.Properties.Roles as Array<{ Ref: string }>
      if (!roles.some((r) => r.Ref === fnRole)) continue
      const doc = policy.Properties.PolicyDocument as { Statement: Json[] }
      for (const st of doc.Statement) {
        const actions = ([] as string[]).concat(st.Action as string | string[])
        const resources = ([] as unknown[]).concat(st.Resource)
        for (const action of actions) {
          for (const resource of resources) pairs.push({ action, resource })
        }
      }
    }
    return pairs
  }

  function fn2(functionId: string): Json {
    return (template.toJSON().Resources as Resources)[functionId]?.Properties as Json
  }

  it('configures the plan function', () => {
    const { props } = fn(PLAN)
    expect(props).toMatchObject({
      Runtime: 'nodejs24.x',
      Architectures: ['arm64'],
      MemorySize: 256,
      Timeout: 10,
    })
    expect((props.Environment as Json).Variables).toEqual({
      TIME_ZONE: 'Asia/Dubai',
      GLUE_DATABASE: 'shortlinks_example_com',
      ACCESS_LOG_TABLE: 'redirect_access',
    })
  })

  it('configures the write function', () => {
    const { props } = fn(WRITE)
    expect(props).toMatchObject({ MemorySize: 512, Timeout: 300 })
    expect((props.Environment as Json).Variables).toEqual({
      TABLE_NAME: { Ref: tableId },
      LINK_TABLE_NAME: 'shortlinks-example-com-data',
    })
  })

  it('creates one-month log groups', () => {
    for (const name of [PLAN, WRITE]) {
      template.hasResourceProperties('AWS::Logs::LogGroup', {
        LogGroupName: `/aws/lambda/${name}`,
        RetentionInDays: 30,
      })
    }
  })

  it('adds no policy to the plan role', () => {
    const planRole = (fn(PLAN).props.Role as { 'Fn::GetAtt': string[] })['Fn::GetAtt'][0]
    const policies = template.findResources('AWS::IAM::Policy') as Resources
    for (const policy of Object.values(policies)) {
      const roles = policy.Properties.Roles as Array<{ Ref: string }>
      expect(roles.map((r) => r.Ref)).not.toContain(planRole)
    }
  })

  it('grants the write function only the pinned permissions', () => {
    const pairs = rolePolicyPairs(fn(WRITE).id)
    expect(new Set(pairs.map((p) => p.action))).toEqual(
      new Set([
        'dynamodb:PutItem',
        'dynamodb:ConditionCheckItem',
        'dynamodb:UpdateItem',
        'athena:GetQueryResults',
        's3:GetObject',
      ]),
    )
    expect(pairs.some((p) => p.resource === '*')).toBe(false)

    const put = pairs.filter((p) => p.action === 'dynamodb:PutItem').map((p) => p.resource)
    expect(put).toContainEqual({ 'Fn::GetAtt': [tableId, 'Arn'] })
    for (const resource of put) {
      if (JSON.stringify(resource) === JSON.stringify({ Ref: 'AWS::NoValue' })) continue
      expect(JSON.stringify(resource)).toContain(tableId)
    }

    for (const action of ['dynamodb:ConditionCheckItem', 'dynamodb:UpdateItem']) {
      const resources = pairs.filter((p) => p.action === action).map((p) => p.resource)
      expect(resources.length).toBeGreaterThan(0)
      expect(
        resources.some((r) => JSON.stringify(r).includes('table/shortlinks-example-com-data')),
      ).toBe(true)
      for (const resource of resources) expect(JSON.stringify(resource)).not.toContain(tableId)
    }

    const athena = pairs.filter((p) => p.action === 'athena:GetQueryResults')
    expect(athena).toHaveLength(1)
    expect(JSON.stringify(athena[0]?.resource)).toContain('workgroup/shortlinks-example-com-stats')

    const s3 = pairs.filter((p) => p.action === 's3:GetObject')
    expect(s3).toHaveLength(1)
    expect(JSON.stringify(s3[0]?.resource)).toMatch(/\/results\/\*"/)
  })
})
