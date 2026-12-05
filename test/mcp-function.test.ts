import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { McpFunction } from '../lib/mcp-function.js'
import { parseSettings, settingsFromConfig } from '../src/shared/settings.js'
import { testApp, testBlockedCodesFile } from './helpers/app.js'

const FUNCTION_NAME = 'shortlinks-example-com-mcp'

const config = loadConfig('test/fixtures/deploy.json')

function synth(custom: DeployConfig = config): Template {
  const stack = new cdk.Stack(testApp(), 'Test', {
    env: { account: '111111111111', region: 'eu-west-1' },
  })
  new McpFunction(stack, 'Mcp', {
    config: custom,
    mcpTable: dynamodb.Table.fromTableName(stack, 'McpTable', 'shortlinks-example-com-mcp'),
    blockedCodesFile: testBlockedCodesFile(),
  })
  return Template.fromStack(stack)
}

const template = synth()

interface Statement {
  Action: string | string[]
  Resource: unknown
  Condition?: Record<string, Record<string, string[]>>
}

interface Props {
  ReservedConcurrentExecutions?: number
  Timeout: number
  Environment: { Variables: Record<string, string> }
  PolicyDocument: { Statement: Statement[] }
}

interface Resource {
  Type: string
  Properties: Props
}

function mcpFunction(t: Template): Resource {
  const found = t.findResources('AWS::Lambda::Function', {
    Properties: { FunctionName: FUNCTION_NAME },
  }) as Record<string, Resource>
  return Object.values(found)[0]!
}

function statements(t: Template = template): Statement[] {
  return Object.values(t.findResources('AWS::IAM::Policy') as Record<string, Resource>).flatMap(
    (policy) => policy.Properties.PolicyDocument.Statement,
  )
}

function list<T>(value: T | T[]): T[] {
  return Array.isArray(value) ? value : [value]
}

function actionsOn(fragment: string): Set<string> {
  const found = new Set<string>()
  for (const st of statements()) {
    for (const resource of list(st.Resource)) {
      if (JSON.stringify(resource).includes(fragment)) {
        for (const action of list(st.Action)) found.add(action)
      }
    }
  }
  return found
}

describe('McpFunction', () => {
  it('configures the function from config', () => {
    const fn = mcpFunction(template)
    expect(fn).toBeDefined()
    expect(fn.Properties.ReservedConcurrentExecutions).toBe(10)
    expect(fn.Properties.Timeout).toBe(15)
  })

  it('drops reserved concurrency to 0 when paused', () => {
    expect(
      mcpFunction(synth({ ...config, mcpPaused: true })).Properties.ReservedConcurrentExecutions,
    ).toBe(0)
  })

  it('passes every variable the handler reads', () => {
    const env = mcpFunction(template).Properties.Environment.Variables
    expect(env).toEqual({
      SETTINGS: expect.any(String) as string,
      TABLE_NAME: 'shortlinks-example-com-data',
      STATS_TABLE_NAME: 'shortlinks-example-com-stats',
      MCP_TABLE_NAME: 'shortlinks-example-com-mcp',
      FETCHER_FUNCTION: 'shortlinks-example-com-fetcher',
      WEB_RISK_SECRET: 'shortlinks-example-com/web-risk',
      MCP_ORIGIN_SECRET: 'shortlinks-example-com/mcp-origin',
      MCP_TOKEN_SECRET: 'shortlinks-example-com/mcp-token',
      MAIL_CONFIG_SET: 'shortlinks-example-com-mail',
      ALERT_EMAIL: 'ops@example.com',
      MCP_SERVER_VERSION: expect.stringMatching(/^\d+\.\d+\.\d+/) as string,
    })
    expect(parseSettings(env.SETTINGS!)).toEqual(
      settingsFromConfig(config, { app: 'app.example.com' }),
    )
  })

  it('creates a function URL with no IAM auth', () => {
    template.hasResourceProperties('AWS::Lambda::Url', { AuthType: 'NONE' })
  })

  it('creates a one-month log group', () => {
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: `/aws/lambda/${FUNCTION_NAME}`,
      RetentionInDays: 30,
    })
  })

  it('reads exactly the three secrets it uses', () => {
    const secretStatements = statements().filter((st) =>
      list(st.Action).includes('secretsmanager:GetSecretValue'),
    )
    expect(secretStatements).toHaveLength(1)
    const resources = list(secretStatements[0]!.Resource).map((r) => JSON.stringify(r))
    expect(resources).toHaveLength(3)
    for (const name of ['web-risk', 'mcp-origin', 'mcp-token']) {
      expect(
        resources.some((r) => r.includes(`secret:shortlinks-example-com/${name}-??????`)),
      ).toBe(true)
    }
  })

  it('grants only the DynamoDB actions its code path uses', () => {
    expect(actionsOn('table/shortlinks-example-com-data"')).toEqual(
      new Set([
        'dynamodb:GetItem',
        'dynamodb:PutItem',
        'dynamodb:UpdateItem',
        'dynamodb:DeleteItem',
        'dynamodb:Query',
        'dynamodb:ConditionCheckItem',
      ]),
    )
    expect(actionsOn('table/shortlinks-example-com-data/index/gsi1')).toEqual(
      new Set(['dynamodb:Query']),
    )
    expect(actionsOn('table/shortlinks-example-com-stats')).toEqual(new Set(['dynamodb:Query']))
    expect(actionsOn('table/shortlinks-example-com-mcp')).toEqual(
      new Set(['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem']),
    )
    expect(JSON.stringify(statements())).not.toContain('gsi2')
  })

  it('limits data table and index access to the partitions MCP uses', () => {
    const on = (fragment: string) =>
      statements().filter((st) =>
        list(st.Resource).some((r) => JSON.stringify(r).includes(fragment)),
      )
    const leading = (st: Statement) =>
      st.Condition?.['ForAllValues:StringLike']?.['dynamodb:LeadingKeys']
    const table = on('table/shortlinks-example-com-data"')
    expect(table.length).toBeGreaterThan(0)
    for (const st of table) {
      expect(leading(st)).toEqual([
        'LINK#*',
        'MEMBER#*',
        'MCPGRANT#*',
        'MCPCODE#*',
        'BLOCK#*',
        'COUNT#*',
        'BLOCKLIST',
      ])
    }
    const index = on('table/shortlinks-example-com-data/index/gsi1')
    expect(index.length).toBeGreaterThan(0)
    for (const st of index) expect(leading(st)).toEqual(['OWNER#*', 'MCPGRANTS#*'])
  })

  it('grants SES SendEmail only', () => {
    const ses = statements()
      .flatMap((st) => list(st.Action))
      .filter((a) => a.startsWith('ses:'))
    expect(ses).toEqual(['ses:SendEmail'])
  })

  it('never grants Scan, dynamodb:* or DynamoDB on every resource', () => {
    for (const st of statements()) {
      const actions = list(st.Action)
      expect(actions).not.toContain('dynamodb:Scan')
      expect(actions).not.toContain('dynamodb:*')
      if (actions.some((a) => a.startsWith('dynamodb:'))) {
        expect(list(st.Resource)).not.toContain('*')
      }
    }
  })

  it('invokes only the fetcher function', () => {
    expect(
      [...actionsOn('function:shortlinks-example-com-fetcher')].filter((a) =>
        a.startsWith('lambda:'),
      ),
    ).toEqual(['lambda:InvokeFunction'])
    const invoke = statements().filter((st) => list(st.Action).includes('lambda:InvokeFunction'))
    expect(invoke.flatMap((st) => list(st.Resource))).toHaveLength(1)
  })
})
