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
      adminStack: 'shortlinks-example-com-admin',
      adminFunction: 'shortlinks-example-com-admin-api',
      adminAcl: 'shortlinks-example-com-admin-acl',
      userPool: 'shortlinks-example-com-users',
      userPoolClient: 'shortlinks-example-com-admin-web',
      googleOAuthSecret: 'shortlinks-example-com/google-oauth',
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

describe('admin names', () => {
  it('keeps every admin name within 64 characters for the longest domain', () => {
    const names = siteNames('a'.repeat(35) + '.com')
    const adminNames = [
      names.adminStack,
      names.adminFunction,
      names.adminAcl,
      names.userPool,
      names.userPoolClient,
      names.googleOAuthSecret,
    ]
    for (const name of adminNames) {
      expect(name.length).toBeLessThanOrEqual(64)
    }
    expect(names.adminStack.length).toBe(56)
    expect(names.googleOAuthSecret.length).toBe(63)
  })
})

describe('siteHosts', () => {
  it('prefixes the domain with the subdomains', () => {
    expect(siteHosts('example.com', { admin: 'admin', auth: 'auth' })).toEqual({
      admin: 'admin.example.com',
      auth: 'auth.example.com',
    })
    expect(siteHosts('example.com', { admin: 'manage', auth: 'login' })).toEqual({
      admin: 'manage.example.com',
      auth: 'login.example.com',
    })
  })

  it('accepts hostnames of 64 characters and rejects 65', () => {
    const domain = 'a'.repeat(54) + '.com'
    const hosts = siteHosts(domain, { admin: 'admin', auth: 'auth' })
    expect(hosts.admin.length).toBe(64)
    expect(() => siteHosts('a'.repeat(55) + '.com', { admin: 'admin', auth: 'auth' })).toThrow(
      `Domain ${'a'.repeat(55)}.com is too long for the admin hostnames (max 64): admin.`,
    )
  })
})
