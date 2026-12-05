export interface SiteNames {
  prefix: string
  edgeStack: string
  appStack: string
  table: string
  redirectFunction: string
  referrerFunction: string
  siteIndexFunction: string
  utmFunction: string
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
  appAccessLogSource: string
  appAccessLogDestination: string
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
  recaptchaSecret: string
  mailConfigSet: string
  accessLogGroup: string
  appAccessLogGroup: string
  statsLogGroup: string
  recheckFailedAlarm: string
  mailBounceAlarm: string
  mailComplaintAlarm: string
  mcpEdgeStack: string
  mcpStack: string
  mcpTable: string
  mcpFunction: string
  mcpAcl: string
  mcpTokenFunction: string
  mcpKeyStore: string
  mcpResponseHeaders: string
  mcpOriginSecret: string
  mcpTokenSecret: string
  appRoutesFunction: string
  mcpAccessLogSource: string
  mcpAccessLogDestination: string
  mcpAccessLogGroup: string
  mcpInvocationsAlarm: string
  mcpEdgeParameters: string
}

// Delivery source and destination names allow 60 characters; the other checked names 64.
const DELIVERY_NAME_MAX = 60
const NAME_MAX = 64

export function siteNames(slug: string): SiteNames {
  const prefix = `shortlinks-${slug}`
  const names: Omit<
    SiteNames,
    | 'accessLogGroup'
    | 'appAccessLogGroup'
    | 'statsLogGroup'
    | 'recheckFailedAlarm'
    | 'mailBounceAlarm'
    | 'mailComplaintAlarm'
    | 'mcpAccessLogGroup'
    | 'mcpInvocationsAlarm'
    | 'mcpEdgeParameters'
  > = {
    prefix,
    edgeStack: `${prefix}-edge`,
    appStack: `${prefix}-app`,
    table: `${prefix}-data`,
    redirectFunction: `${prefix}-redirect`,
    referrerFunction: `${prefix}-referrer-host`,
    siteIndexFunction: `${prefix}-site-index`,
    utmFunction: `${prefix}-utm-tags`,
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
    appAccessLogSource: `${prefix}-app-log-src`,
    appAccessLogDestination: `${prefix}-app-log-dst`,
    glueDatabase: `shortlinks_${slug.replace(/-/g, '_')}`,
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
    recaptchaSecret: `${prefix}/recaptcha`,
    mailConfigSet: `${prefix}-mail`,
    mcpEdgeStack: `${prefix}-mcp-edge`,
    mcpStack: `${prefix}-mcp`,
    mcpTable: `${prefix}-mcp`,
    mcpFunction: `${prefix}-mcp`,
    mcpAcl: `${prefix}-mcp-acl`,
    mcpTokenFunction: `${prefix}-mcp-token`,
    mcpKeyStore: `${prefix}-mcp-keys`,
    mcpResponseHeaders: `${prefix}-mcp-headers`,
    mcpOriginSecret: `${prefix}/mcp-origin`,
    mcpTokenSecret: `${prefix}/mcp-token`,
    appRoutesFunction: `${prefix}-app-routes`,
    mcpAccessLogSource: `${prefix}-mcp-log-src`,
    mcpAccessLogDestination: `${prefix}-mcp-log-dst`,
  }
  const deliveryNames = [
    names.accessLogSource,
    names.accessLogDestination,
    names.appAccessLogSource,
    names.appAccessLogDestination,
    names.mcpAccessLogSource,
    names.mcpAccessLogDestination,
  ]
  const tooLong = [
    ...Object.values(names)
      .filter((n) => n.length > NAME_MAX)
      .map((n) => `${n} (max ${NAME_MAX})`),
    ...deliveryNames
      .filter((n) => n.length > DELIVERY_NAME_MAX)
      .map((n) => `${n} (max ${DELIVERY_NAME_MAX})`),
  ]
  if (tooLong.length > 0) {
    throw new Error(
      `Stack slug ${slug} is too long for AWS resource names; set a shorter stackSlug: ${tooLong.join(', ')}`,
    )
  }
  // Log group names allow 512 characters and alarm names 255, so these are exempt from the checks.
  return {
    ...names,
    accessLogGroup: `/aws/vendedlogs/${prefix}/redirect-access`,
    appAccessLogGroup: `/aws/vendedlogs/${prefix}/app-access`,
    statsLogGroup: `/aws/vendedlogs/states/${prefix}-stats`,
    recheckFailedAlarm: `${prefix}-recheck-failed`,
    mailBounceAlarm: `${prefix}-mail-bounces`,
    mailComplaintAlarm: `${prefix}-mail-complaints`,
    mcpAccessLogGroup: `/aws/vendedlogs/${prefix}/mcp-access`,
    mcpInvocationsAlarm: `${prefix}-mcp-invocations`,
    mcpEdgeParameters: `/${prefix}/mcp-edge`,
  }
}

export interface SiteHosts {
  app: string
  auth: string
  mcp: string
}

export function siteHosts(
  domain: string,
  subdomains: { app: string; auth: string; mcp: string },
): SiteHosts {
  const hosts = {
    app: `${subdomains.app}.${domain}`,
    auth: `${subdomains.auth}.${domain}`,
    mcp: `${subdomains.mcp}.${domain}`,
  }
  for (const host of Object.values(hosts)) {
    if (host.length > 64) {
      throw new Error(`Domain ${domain} is too long for the app hostnames (max 64): ${host}`)
    }
  }
  return hosts
}
