export function siteSlug(domain: string): string {
  return domain.replace(/\./g, '-')
}

export interface SiteNames {
  prefix: string
  edgeStack: string
  appStack: string
  table: string
  redirectFunction: string
  referrerFunction: string
  siteIndexFunction: string
  webAcl: string
  budget: string
  edgeAlertsTopic: string
  alertsTopic: string
  wafBlockedAlarm: string
  throttlesAlarm: string
  logsStack: string
  accessLogStream: string
  accessLogSource: string
  accessLogDestination: string
  accessLogSubscription: string
  appAccessLogStream: string
  appAccessLogSource: string
  appAccessLogDestination: string
  appAccessLogSubscription: string
  glueDatabase: string
  accessLogTable: string
  statsTable: string
  statsWorkgroup: string
  statsStateMachine: string
  statsPlanFunction: string
  statsWriteFunction: string
  statsFullSchedule: string
  statsShortSchedule: string
  statsFailedAlarm: string
  statsStalledAlarm: string
  fetcherFunction: string
  jobsFunction: string
  recheckFunction: string
  recheckSchedule: string
  cleanupSchedule: string
  digestSchedule: string
  mailEventsRule: string
  appSiteStack: string
  appFunction: string
  appAcl: string
  userPool: string
  userPoolClient: string
  googleOAuthSecret: string
  addressKeySecret: string
  webRiskSecret: string
  mailConfigSet: string
  accessLogGroup: string
  appAccessLogGroup: string
  statsLogGroup: string
  recheckFailedAlarm: string
  mailBounceAlarm: string
  mailComplaintAlarm: string
}

export function siteNames(domain: string): SiteNames {
  const prefix = `shortlinks-${siteSlug(domain)}`
  const names: Omit<
    SiteNames,
    | 'accessLogGroup'
    | 'appAccessLogGroup'
    | 'statsLogGroup'
    | 'recheckFailedAlarm'
    | 'mailBounceAlarm'
    | 'mailComplaintAlarm'
  > = {
    prefix,
    edgeStack: `${prefix}-edge`,
    appStack: `${prefix}-app`,
    table: `${prefix}-data`,
    redirectFunction: `${prefix}-redirect`,
    referrerFunction: `${prefix}-referrer-host`,
    siteIndexFunction: `${prefix}-site-index`,
    webAcl: `${prefix}-redirect-acl`,
    budget: `${prefix}-monthly`,
    edgeAlertsTopic: `${prefix}-edge-alerts`,
    alertsTopic: `${prefix}-alerts`,
    wafBlockedAlarm: `${prefix}-waf-blocked`,
    throttlesAlarm: `${prefix}-throttles`,
    logsStack: `${prefix}-logs`,
    accessLogStream: `${prefix}-access-logs`,
    accessLogSource: `${prefix}-log-src`,
    accessLogDestination: `${prefix}-log-dst`,
    accessLogSubscription: `${prefix}-to-firehose`,
    appAccessLogStream: `${prefix}-app-logs`,
    appAccessLogSource: `${prefix}-app-src`,
    appAccessLogDestination: `${prefix}-app-dst`,
    appAccessLogSubscription: `${prefix}-app-firehose`,
    glueDatabase: `shortlinks_${siteSlug(domain).replace(/-/g, '_')}`,
    accessLogTable: 'redirect_access',
    statsTable: `${prefix}-stats`,
    statsWorkgroup: `${prefix}-stats`,
    statsStateMachine: `${prefix}-stats`,
    statsPlanFunction: `${prefix}-stats-plan`,
    statsWriteFunction: `${prefix}-stats-write`,
    statsFullSchedule: `${prefix}-stats-full`,
    statsShortSchedule: `${prefix}-stats-short`,
    statsFailedAlarm: `${prefix}-stats-failed`,
    statsStalledAlarm: `${prefix}-stats-stalled`,
    fetcherFunction: `${prefix}-fetcher`,
    jobsFunction: `${prefix}-jobs`,
    recheckFunction: `${prefix}-recheck`,
    recheckSchedule: `${prefix}-recheck`,
    cleanupSchedule: `${prefix}-cleanup`,
    digestSchedule: `${prefix}-digest`,
    mailEventsRule: `${prefix}-mail-events`,
    appSiteStack: `${prefix}-admin`,
    appFunction: `${prefix}-admin-api`,
    appAcl: `${prefix}-admin-acl`,
    userPool: `${prefix}-users`,
    userPoolClient: `${prefix}-admin-web`,
    googleOAuthSecret: `${prefix}/google-oauth`,
    addressKeySecret: `${prefix}/address-key`,
    webRiskSecret: `${prefix}/web-risk`,
    mailConfigSet: `${prefix}-mail`,
  }
  const tooLong = Object.values(names).filter((n) => n.length > 64)
  if (tooLong.length > 0) {
    throw new Error(
      `Domain ${domain} is too long for AWS resource names (max 64): ${tooLong.join(', ')}`,
    )
  }
  // Log group names allow 512 characters and alarm names 255, so these are exempt from the 64 check.
  return {
    ...names,
    accessLogGroup: `/aws/vendedlogs/${prefix}/redirect-access`,
    appAccessLogGroup: `/aws/vendedlogs/${prefix}/app-access`,
    statsLogGroup: `/aws/vendedlogs/states/${prefix}-stats`,
    recheckFailedAlarm: `${prefix}-recheck-failed`,
    mailBounceAlarm: `${prefix}-mail-bounces`,
    mailComplaintAlarm: `${prefix}-mail-complaints`,
  }
}

export interface SiteHosts {
  app: string
  auth: string
}

export function siteHosts(domain: string, subdomains: { app: string; auth: string }): SiteHosts {
  const hosts = { app: `${subdomains.app}.${domain}`, auth: `${subdomains.auth}.${domain}` }
  for (const host of Object.values(hosts)) {
    if (host.length > 64) {
      throw new Error(`Domain ${domain} is too long for the app hostnames (max 64): ${host}`)
    }
  }
  return hosts
}
