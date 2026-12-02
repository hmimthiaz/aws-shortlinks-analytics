import { describe, expect, it } from 'vitest'

import { siteNames, siteSlug } from '../lib/naming.js'

describe('siteSlug', () => {
  it('replaces dots with dashes', () => {
    expect(siteSlug('example.com')).toBe('example-com')
    expect(siteSlug('a.b.example.com')).toBe('a-b-example-com')
  })
})

describe('siteNames', () => {
  it('derives every resource name from the domain', () => {
    expect(siteNames('example.com')).toEqual({
      prefix: 'shortlinks-example-com',
      edgeStack: 'shortlinks-example-com-edge',
      appStack: 'shortlinks-example-com-app',
      table: 'shortlinks-example-com-data',
      redirectFunction: 'shortlinks-example-com-redirect',
      referrerFunction: 'shortlinks-example-com-referrer-host',
      siteIndexFunction: 'shortlinks-example-com-site-index',
      webAcl: 'shortlinks-example-com-redirect-acl',
      budget: 'shortlinks-example-com-monthly',
      edgeAlertsTopic: 'shortlinks-example-com-edge-alerts',
      alertsTopic: 'shortlinks-example-com-alerts',
      wafBlockedAlarm: 'shortlinks-example-com-waf-blocked',
      throttlesAlarm: 'shortlinks-example-com-throttles',
      logsStack: 'shortlinks-example-com-logs',
      accessLogStream: 'shortlinks-example-com-access-logs',
      accessLogSource: 'shortlinks-example-com-log-src',
      accessLogDestination: 'shortlinks-example-com-log-dst',
      accessLogSubscription: 'shortlinks-example-com-to-firehose',
      glueDatabase: 'shortlinks_example_com',
      accessLogTable: 'redirect_access',
      statsTable: 'shortlinks-example-com-stats',
      statsWorkgroup: 'shortlinks-example-com-stats',
      statsStateMachine: 'shortlinks-example-com-stats',
      statsPlanFunction: 'shortlinks-example-com-stats-plan',
      statsWriteFunction: 'shortlinks-example-com-stats-write',
      statsFullSchedule: 'shortlinks-example-com-stats-full',
      statsShortSchedule: 'shortlinks-example-com-stats-short',
      statsFailedAlarm: 'shortlinks-example-com-stats-failed',
      statsStalledAlarm: 'shortlinks-example-com-stats-stalled',
      accessLogGroup: '/aws/vendedlogs/shortlinks-example-com/redirect-access',
    })
  })

  it('throws when a name would exceed 64 characters', () => {
    expect(() => siteNames('a'.repeat(36) + '.com')).toThrow('too long')
  })

  it('accepts the longest domain that fits', () => {
    expect(() => siteNames('a'.repeat(35) + '.com')).not.toThrow()
  })

  it('keeps every stats name within 64 characters for the longest domain', () => {
    const names = siteNames('a'.repeat(35) + '.com')
    const statsNames = [
      names.statsTable,
      names.statsWorkgroup,
      names.statsStateMachine,
      names.statsPlanFunction,
      names.statsWriteFunction,
      names.statsFullSchedule,
      names.statsShortSchedule,
      names.statsFailedAlarm,
      names.statsStalledAlarm,
    ]
    for (const name of statsNames) {
      expect(name.length).toBeLessThanOrEqual(64)
    }
    expect(names.statsTable.length).toBe(56)
    expect(names.statsFailedAlarm.length).toBe(63)
    expect(names.statsStalledAlarm.length).toBe(64)
  })

  it('keeps delivery source and destination names within 60 characters', () => {
    const names = siteNames('a'.repeat(35) + '.com')
    expect(names.accessLogSource.length).toBeLessThanOrEqual(60)
    expect(names.accessLogDestination.length).toBeLessThanOrEqual(60)
  })

  it('does not length-check the access log group', () => {
    const names = siteNames('a'.repeat(35) + '.com')
    expect(names.accessLogGroup.length).toBeGreaterThan(64)
  })
})
