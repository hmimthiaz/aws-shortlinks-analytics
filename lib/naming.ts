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
  accessLogGroup: string
}

export function siteNames(domain: string): SiteNames {
  const prefix = `shortlinks-${siteSlug(domain)}`
  const names: Omit<SiteNames, 'accessLogGroup'> = {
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
  }
  const tooLong = Object.values(names).filter((n) => n.length > 64)
  if (tooLong.length > 0) {
    throw new Error(
      `Domain ${domain} is too long for AWS resource names (max 64): ${tooLong.join(', ')}`,
    )
  }
  // Log group names allow 512 characters, so this name is exempt from the 64 check.
  return { ...names, accessLogGroup: `/aws/vendedlogs/${prefix}/redirect-access` }
}
