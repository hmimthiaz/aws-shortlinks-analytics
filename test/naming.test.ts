import { describe, expect, it } from 'vitest'

import { siteHosts, siteNames } from '../lib/naming.js'

// The longest slug whose names all fit: the delivery names (60) bind first.
const longest = 'a'.repeat(37)

describe('siteNames', () => {
  it('derives every resource name from the stack slug', () => {
    expect(siteNames('example-com')).toEqual({
      prefix: 'shortlinks-example-com',
      edgeStack: 'shortlinks-example-com-edge',
      appStack: 'shortlinks-example-com-app',
      table: 'shortlinks-example-com-data',
      redirectFunction: 'shortlinks-example-com-redirect',
      referrerFunction: 'shortlinks-example-com-referrer-host',
      siteIndexFunction: 'shortlinks-example-com-site-index',
      utmFunction: 'shortlinks-example-com-utm-tags',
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
      appAccessLogSource: 'shortlinks-example-com-app-log-src',
      appAccessLogDestination: 'shortlinks-example-com-app-log-dst',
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
      recaptchaSecret: 'shortlinks-example-com/recaptcha',
      accessLogGroup: '/aws/vendedlogs/shortlinks-example-com/redirect-access',
      appAccessLogGroup: '/aws/vendedlogs/shortlinks-example-com/app-access',
      statsLogGroup: '/aws/vendedlogs/states/shortlinks-example-com-stats',
      recheckFailedAlarm: 'shortlinks-example-com-recheck-failed',
      mailConfigSet: 'shortlinks-example-com-mail',
      mailBounceAlarm: 'shortlinks-example-com-mail-bounces',
      mailComplaintAlarm: 'shortlinks-example-com-mail-complaints',
      mcpEdgeStack: 'shortlinks-example-com-mcp-edge',
      mcpStack: 'shortlinks-example-com-mcp',
      mcpTable: 'shortlinks-example-com-mcp',
      mcpFunction: 'shortlinks-example-com-mcp',
      mcpAcl: 'shortlinks-example-com-mcp-acl',
      mcpTokenFunction: 'shortlinks-example-com-mcp-token',
      mcpKeyStore: 'shortlinks-example-com-mcp-keys',
      mcpResponseHeaders: 'shortlinks-example-com-mcp-headers',
      mcpOriginSecret: 'shortlinks-example-com/mcp-origin',
      mcpTokenSecret: 'shortlinks-example-com/mcp-token',
      appRoutesFunction: 'shortlinks-example-com-app-routes',
      mcpAccessLogSource: 'shortlinks-example-com-mcp-log-src',
      mcpAccessLogDestination: 'shortlinks-example-com-mcp-log-dst',
      mcpAccessLogGroup: '/aws/vendedlogs/shortlinks-example-com/mcp-access',
      mcpInvocationsAlarm: 'shortlinks-example-com-mcp-invocations',
      mcpEdgeParameters: '/shortlinks-example-com/mcp-edge',
    })
  })

  it('names everything from a chosen stack slug, with underscores for Glue', () => {
    const names = siteNames('my-links')
    expect(names.appStack).toBe('shortlinks-my-links-app')
    expect(names.appSiteStack).toBe('shortlinks-my-links-admin')
    expect(names.table).toBe('shortlinks-my-links-data')
    expect(names.glueDatabase).toBe('shortlinks_my_links')
    expect(names.googleOAuthSecret).toBe('shortlinks-my-links/google-oauth')
  })

  it('accepts the longest slug that fits', () => {
    expect(() => siteNames(longest)).not.toThrow()
  })

  it('throws when a delivery source or destination name would exceed 60 characters', () => {
    expect(() => siteNames(longest + 'a')).toThrow(`shortlinks-${longest}a-app-log-dst (max 60)`)
  })

  it('keeps every delivery source and destination name within 60 characters', () => {
    const names = siteNames(longest)
    const deliveryNames = [
      names.accessLogSource,
      names.accessLogDestination,
      names.appAccessLogSource,
      names.appAccessLogDestination,
    ]
    for (const name of deliveryNames) expect(name.length).toBeLessThanOrEqual(60)
    expect(names.appAccessLogDestination.length).toBe(60)
  })

  it('keeps every stats name within 64 characters for the longest slug', () => {
    const names = siteNames(longest)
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
    expect(names.statsTable.length).toBe(54)
    expect(names.statsStalledAlarm.length).toBe(62)
  })

  it('does not length-check the access log group', () => {
    expect(siteNames(longest).accessLogGroup.length).toBeGreaterThan(64)
  })
})

describe('app site names', () => {
  it('keeps every app site name within 64 characters for the longest slug', () => {
    const names = siteNames(longest)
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
    expect(names.appSiteStack.length).toBe(54)
    expect(names.googleOAuthSecret.length).toBe(61)
  })
})

describe('mcp names', () => {
  it('names the MCP stacks and resources', () => {
    const names = siteNames('example-com')
    expect(names).toMatchObject({
      mcpStack: 'shortlinks-example-com-mcp',
      mcpEdgeStack: 'shortlinks-example-com-mcp-edge',
      mcpOriginSecret: 'shortlinks-example-com/mcp-origin',
      mcpTokenSecret: 'shortlinks-example-com/mcp-token',
      mcpAccessLogGroup: '/aws/vendedlogs/shortlinks-example-com/mcp-access',
      appRoutesFunction: 'shortlinks-example-com-app-routes',
      mcpEdgeParameters: '/shortlinks-example-com/mcp-edge',
    })
  })

  it('rejects a slug whose mcp delivery name is too long', () => {
    expect(() => siteNames('a'.repeat(38))).toThrow('is too long for AWS resource names')
  })
})

describe('siteHosts', () => {
  it('prefixes the domain with the subdomains', () => {
    expect(siteHosts('example.com', { app: 'app', auth: 'auth', mcp: 'mcp' })).toEqual({
      app: 'app.example.com',
      auth: 'auth.example.com',
      mcp: 'mcp.example.com',
    })
    expect(siteHosts('example.com', { app: 'manage', auth: 'login', mcp: 'ai' })).toEqual({
      app: 'manage.example.com',
      auth: 'login.example.com',
      mcp: 'ai.example.com',
    })
  })

  it('accepts hostnames of 64 characters and rejects 65', () => {
    const domain = 'a'.repeat(55) + '.com'
    const hosts = siteHosts(domain, { app: 'app', auth: 'auth', mcp: 'mcp' })
    expect(hosts.auth.length).toBe(64)
    expect(() =>
      siteHosts('a'.repeat(56) + '.com', { app: 'app', auth: 'auth', mcp: 'mcp' }),
    ).toThrow(`Domain ${'a'.repeat(56)}.com is too long for the app hostnames (max 64): auth.`)
  })
})
