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
}

export function siteNames(domain: string): SiteNames {
  const prefix = `shortlinks-${siteSlug(domain)}`
  const names: SiteNames = {
    prefix,
    edgeStack: `${prefix}-edge`,
    appStack: `${prefix}-app`,
    table: `${prefix}-data`,
    redirectFunction: `${prefix}-redirect`,
    referrerFunction: `${prefix}-referrer-host`,
    siteIndexFunction: `${prefix}-site-index`,
    webAcl: `${prefix}-redirect-acl`,
    budget: `${prefix}-monthly`,
  }
  const tooLong = (Object.values(names) as string[]).filter((n) => n.length > 64)
  if (tooLong.length > 0) {
    throw new Error(
      `Domain ${domain} is too long for AWS resource names (max 64): ${tooLong.join(', ')}`,
    )
  }
  return names
}
