import { describe, expect, it } from 'vitest'

import { siteHosts, siteNames, siteSlug } from '../lib/naming.js'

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
      appAccessLogStream: 'shortlinks-example-com-app-logs',
      appAccessLogSource: 'shortlinks-example-com-app-src',
      appAccessLogDestination: 'shortlinks-example-com-app-dst',
      appAccessLogSubscription: 'shortlinks-example-com-app-firehose',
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
      fetcherFunction: 'shortlinks-example-com-fetcher',
      jobsFunction: 'shortlinks-example-com-jobs',
      recheckFunction: 'shortlinks-example-com-recheck',
      recheckSchedule: 'shortlinks-example-com-recheck',
      cleanupSchedule: 'shortlinks-example-com-cleanup',
      digestSchedule: 'shortlinks-example-com-digest',
      mailEventsRule: 'shortlinks-example-com-mail-events',
      appSiteStack: 'shortlinks-example-com-admin',
      appFunction: 'shortlinks-example-com-admin-api',
      appAcl: 'shortlinks-example-com-admin-acl',
      userPool: 'shortlinks-example-com-users',
      userPoolClient: 'shortlinks-example-com-admin-web',
      googleOAuthSecret: 'shortlinks-example-com/google-oauth',
      addressKeySecret: 'shortlinks-example-com/address-key',
      webRiskSecret: 'shortlinks-example-com/web-risk',
      accessLogGroup: '/aws/vendedlogs/shortlinks-example-com/redirect-access',
      appAccessLogGroup: '/aws/vendedlogs/shortlinks-example-com/app-access',
      statsLogGroup: '/aws/vendedlogs/states/shortlinks-example-com-stats',
      recheckFailedAlarm: 'shortlinks-example-com-recheck-failed',
      mailConfigSet: 'shortlinks-example-com-mail',
      mailBounceAlarm: 'shortlinks-example-com-mail-bounces',
      mailComplaintAlarm: 'shortlinks-example-com-mail-complaints',
    })
  })

  it('throws when a name would exceed 64 characters', () => {
    expect(() => siteNames('a'.repeat(36) + '.com')).toThrow('too long')
  })

  it('accepts the longest domain that fits', () => {
    expect(() => siteNames('a'.repeat(35) + '.com')).not.toThrow()
  })

  it('does not length-check the re-check alarm', () => {
    expect(siteNames('a'.repeat(35) + '.com').recheckFailedAlarm).toHaveLength(65)
  })

  it('does not length-check the mail alarms', () => {
    expect(siteNames('a'.repeat(35) + '.com').mailComplaintAlarm).toHaveLength(66)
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
    expect(names.appAccessLogSource.length).toBeLessThanOrEqual(60)
    expect(names.appAccessLogDestination.length).toBeLessThanOrEqual(60)
  })

  it('does not length-check the access log group', () => {
    const names = siteNames('a'.repeat(35) + '.com')
    expect(names.accessLogGroup.length).toBeGreaterThan(64)
  })
})

describe('app site names', () => {
  it('keeps every app site name within 64 characters for the longest domain', () => {
    const names = siteNames('a'.repeat(35) + '.com')
    const appNames = [
      names.appSiteStack,
      names.appFunction,
      names.appAcl,
      names.userPool,
      names.userPoolClient,
      names.googleOAuthSecret,
      names.addressKeySecret,
    ]
    for (const name of appNames) {
      expect(name.length).toBeLessThanOrEqual(64)
    }
    expect(names.appSiteStack.length).toBe(56)
    expect(names.googleOAuthSecret.length).toBe(63)
    expect(names.addressKeySecret.length).toBe(62)
  })
})

describe('siteHosts', () => {
  it('prefixes the domain with the subdomains', () => {
    expect(siteHosts('example.com', { app: 'app', auth: 'auth' })).toEqual({
      app: 'app.example.com',
      auth: 'auth.example.com',
    })
    expect(siteHosts('example.com', { app: 'manage', auth: 'login' })).toEqual({
      app: 'manage.example.com',
      auth: 'login.example.com',
    })
  })

  it('accepts hostnames of 64 characters and rejects 65', () => {
    const domain = 'a'.repeat(55) + '.com'
    const hosts = siteHosts(domain, { app: 'app', auth: 'auth' })
    expect(hosts.auth.length).toBe(64)
    expect(() => siteHosts('a'.repeat(56) + '.com', { app: 'app', auth: 'auth' })).toThrow(
      `Domain ${'a'.repeat(56)}.com is too long for the app hostnames (max 64): auth.`,
    )
  })
})
