import { readFileSync, writeFileSync } from 'node:fs'
import type * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { buildApp } from '../lib/app.js'
import { testApp } from './helpers/app.js'

const FIXTURE = 'test/fixtures/stack-identity.json'
const NAME_PROPS = [
  'FunctionName',
  'TableName',
  'Name',
  'UserPoolName',
  'ClientName',
  'Domain',
  'DomainName',
  'LogGroupName',
  'BucketName',
  'StateMachineName',
  'AlarmName',
  'TopicName',
  'ScheduleName',
  'DeliveryStreamName',
  'WorkGroupName',
]
type Names = Record<string, unknown>
type Identity = Record<string, Record<string, { Type: string; names: Names }>>

// '<stack id>/<logical id>' → the name properties planned to change, with their new values.
const PLANNED_CHANGES: Record<string, Names> = {
  'Admin/Distribution830FAC52': { 'DistributionConfig.Aliases': ['app.example.com'] },
  'Admin/AdminRecord89D45872': { Name: 'app.example.com.' },
  'Admin/AdminRecordIpv6644EAA13': { Name: 'app.example.com.' },
  'App/RedirectCdnDistribution2D2901CD': {
    'DistributionConfig.Aliases': ['example.com', 'www.example.com'],
  },
}

// '<stack id>/<logical id>' of snapshot resources deliberately removed; deploy the release that
// replaced each one first.
const PLANNED_REMOVALS: ReadonlySet<string> = new Set(['Edge/Certificate4E7ABB08'])

const plain = (v: unknown): unknown =>
  typeof v === 'string' || (Array.isArray(v) && v.every((i) => typeof i === 'string'))
    ? v
    : '<token>'

function stackIdentity(stack: cdk.Stack): Identity[string] {
  const resources = Template.fromStack(stack).toJSON().Resources as Record<
    string,
    { Type: string; Properties?: Names }
  >
  const entries: Identity[string] = {}
  for (const logicalId of Object.keys(resources).sort()) {
    const { Type, Properties = {} } = resources[logicalId]!
    const names: Names = {}
    for (const prop of NAME_PROPS) if (prop in Properties) names[prop] = plain(Properties[prop])
    const dist = Properties.DistributionConfig as Names | undefined
    if (dist && 'Aliases' in dist) names['DistributionConfig.Aliases'] = plain(dist.Aliases)
    entries[logicalId] = { Type, names }
  }
  return entries
}

function appIdentity(config: DeployConfig): Identity {
  const built = buildApp(config, testApp())
  return {
    Edge: stackIdentity(built.edge),
    App: stackIdentity(built.main),
    Logs: stackIdentity(built.logs),
    Admin: stackIdentity(built.appSite),
  }
}

const fixtureConfig = loadConfig('test/fixtures/deploy.json')
const current = appIdentity(fixtureConfig)
const withAppLogs = appIdentity({ ...fixtureConfig, appPricingPlan: 'pro' })
if (process.env.UPDATE_STACK_IDENTITY === '1')
  writeFileSync(FIXTURE, `${JSON.stringify(current, null, 2)}\n`)
const snapshot = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Identity

describe('stack identity', () => {
  it.each([
    ['the fixture config', current],
    ['app access logs on', withAppLogs],
  ])('keeps every snapshot resource with the same type and physical names (%s)', (_, built) => {
    for (const [stackId, entries] of Object.entries(snapshot)) {
      for (const [logicalId, entry] of Object.entries(entries)) {
        const key = `${stackId}/${logicalId}`
        if (PLANNED_REMOVALS.has(key)) continue
        const now = built[stackId]?.[logicalId]
        expect(now, key).toBeDefined()
        expect(now?.Type, key).toBe(entry.Type)
        expect(now?.names, key).toEqual({ ...entry.names, ...PLANNED_CHANGES[key] })
      }
    }
  })

  it('removes only snapshot resources listed in PLANNED_REMOVALS', () => {
    for (const key of PLANNED_REMOVALS) {
      const [stackId = '', logicalId = ''] = key.split('/')
      expect(snapshot[stackId]?.[logicalId], key).toBeDefined()
      expect(current[stackId]?.[logicalId], key).toBeUndefined()
    }
  })

  it('names only snapshot resources and name properties in PLANNED_CHANGES', () => {
    for (const [key, names] of Object.entries(PLANNED_CHANGES)) {
      const [stackId = '', logicalId = ''] = key.split('/')
      const entry = snapshot[stackId]?.[logicalId]
      expect(entry, key).toBeDefined()
      for (const prop of Object.keys(names)) expect(entry?.names, key).toHaveProperty([prop])
    }
  })
})
