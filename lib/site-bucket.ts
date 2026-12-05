import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import * as s3 from 'aws-cdk-lib/aws-s3'
import { Construct } from 'constructs'
import { type DeployConfig, mcpCallsPerDay, mcpPublic } from '../config/schema.js'
import type { LoadedSite } from '../config/site-load.js'
import { contactFormPublished } from '../src/shared/settings.js'
import { sitePages } from '../src/shared/site-pages.js'
import { days } from '../src/shared/time.js'
import { siteHosts } from './naming.js'
import { acknowledge } from './nag.js'
import { discoveryFiles } from './site/discovery.js'
import { escapeHtml } from './site/html.js'
import { pageMarkdown } from './site/markdown.js'
import { fillValues, renderPage } from './site/page.js'
import type { PageContext } from './site/sections.js'
import { BINARY_DIRS } from './typed-files.js'
import { compileTailwindCss } from './tailwind.js'

export const SITE_DIR = fileURLToPath(new URL('../site', import.meta.url))

const packageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { repository: { url: string } }

export const DEFAULT_SOURCE_URL = packageJson.repository.url
  .replace(/^git\+/, '')
  .replace(/\.git$/, '')

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set(['.html', '.css', '.svg', '.txt', '.js'])

const SITE_CSS_SOURCE = 'site.css'
const PARTIALS_DIR = 'partials'
const ANALYTICS_POLICY_PARTIAL = 'partials/analytics-policy.html'
const MCP_PAGE = 'mcp.html'

type SiteLimits = Pick<
  DeployConfig['limits'],
  | 'inviteExpiryDays'
  | 'inviteMemoryDays'
  | 'pendingRequestDays'
  | 'rejectionCooldownDays'
  | 'strangerCleanupDays'
  | 'deletedLinkRecoveryDays'
  | 'deletedAccountRecoveryDays'
  | 'editCooldownHours'
  | 'recheckIntervalDays'
  | 'contactMessageDays'
  | 'linksPerUserPerDay'
  | 'linkChecksPerMemberPerDay'
  | 'mcpCallsPerMemberPerMinute'
  | 'mcpCallsPerMemberPerHour'
  | 'mcpCallsPerMemberPerDay'
  | 'mcpStatsCallsPerMemberPerDay'
  | 'mcpConnectionsPerMember'
>

export interface SiteValues {
  domain: string
  contactEmail: string
  operatorName: string
  googleAnalyticsId?: string
  mailDomain: string
  limits: SiteLimits
  appHost: string
  invitesEnabled: boolean
  emailsEnabled: boolean
  passUtmTags: boolean
  contactForm?: { siteKey: string }
  mcp?: { host: string; paused: boolean; callsPerDay: number }
  site: LoadedSite
  year: number
}

export function siteValuesFromConfig(
  config: DeployConfig,
  site: LoadedSite,
  year: number,
): SiteValues {
  const hosts = siteHosts(config.domain, config.subdomains)
  return {
    domain: config.domain,
    contactEmail: config.contactEmail,
    operatorName: config.operatorName,
    googleAnalyticsId: config.googleAnalyticsId,
    mailDomain: `${config.mailSubdomain}.${config.domain}`,
    limits: config.limits,
    appHost: hosts.app,
    invitesEnabled: config.invitesEnabled,
    emailsEnabled: config.emailsEnabled,
    passUtmTags: config.passUtmTags,
    ...(contactFormPublished(config) ? { contactForm: { siteKey: config.recaptcha.siteKey } } : {}),
    ...(mcpPublic(config)
      ? {
          mcp: {
            host: hosts.mcp,
            paused: config.mcpPaused,
            callsPerDay: mcpCallsPerDay(config),
          },
        }
      : {}),
    site,
    year,
  }
}

function siteKey(dir: string, path: string): string {
  return path
    .slice(dir.length + 1)
    .split('\\')
    .join('/')
}

function isBinaryKey(key: string): boolean {
  return BINARY_DIRS.some((binaryDir) => key.startsWith(binaryDir))
}

function walkFiles(root: string): { name: string; path: string }[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => ({ name: entry.name, path: join(entry.parentPath, entry.name) }))
}

function readSiteFiles(dir: string): Map<string, string> {
  const files = new Map<string, string>()
  for (const { path } of walkFiles(dir)) {
    const key = siteKey(dir, path)
    if (isBinaryKey(key)) continue
    if (!TEXT_EXTENSIONS.has(extname(path))) {
      throw new Error(`Unsupported site file type: ${path}`)
    }
    files.set(key, readFileSync(path, 'utf8'))
  }
  return files
}

function domainLabel(domain: string): string {
  const dot = domain.lastIndexOf('.')
  return dot === -1 ? domain : domain.slice(0, dot)
}

function webManifest(domain: string): string {
  const icon = (file: string, size: number) => ({
    src: `/site/assets/brand/${file}`,
    sizes: `${size}x${size}`,
    type: 'image/png',
  })
  return JSON.stringify({
    id: '/',
    name: domain,
    short_name: domainLabel(domain),
    start_url: '/',
    scope: '/',
    display: 'browser',
    theme_color: '#0a0a0a',
    background_color: '#ffffff',
    icons: [
      icon('icon-192.png', 192),
      icon('icon-512.png', 512),
      { ...icon('icon-maskable-512.png', 512), purpose: 'maskable' },
    ],
  })
}

export function siteBinaryFiles(dir: string, values: SiteValues): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  for (const binaryDir of BINARY_DIRS) {
    const root = join(dir, binaryDir)
    if (!existsSync(root)) continue
    for (const { name, path } of walkFiles(root)) {
      if (!name.startsWith('.')) files.set(siteKey(dir, path), readFileSync(path))
    }
  }
  for (const image of values.site.images.values()) {
    files.set(`assets/custom/${image.name}`, image.bytes)
  }
  files.set('assets/brand/site.webmanifest', Buffer.from(webManifest(values.domain)))
  return files
}

function isPage(key: string): boolean {
  return key.endsWith('.html') && !key.includes('/')
}

function sourceUrlOf(values: SiteValues): string {
  return values.site.content.sourceUrl ?? DEFAULT_SOURCE_URL
}

function htmlValues(values: SiteValues) {
  const { domain, limits } = values
  const label = domainLabel(domain)
  const sourceUrl = sourceUrlOf(values)
  const sourceRepo = sourceUrl.split('/').filter(Boolean).at(-1) ?? sourceUrl
  return {
    SITE_NAME: escapeHtml(domain),
    SITE_LABEL: escapeHtml(label),
    SITE_TLD: escapeHtml(domain.slice(label.length)),
    CONTACT_EMAIL: escapeHtml(values.contactEmail),
    OPERATOR_NAME: escapeHtml(values.operatorName),
    MAIL_DOMAIN: escapeHtml(values.mailDomain),
    INVITE_EXPIRY_DAYS: escapeHtml(days(limits.inviteExpiryDays)),
    INVITE_MEMORY_DAYS: escapeHtml(days(limits.inviteMemoryDays)),
    PENDING_REQUEST_DAYS: escapeHtml(days(limits.pendingRequestDays)),
    REJECTION_COOLDOWN_DAYS: escapeHtml(days(limits.rejectionCooldownDays)),
    STRANGER_CLEANUP_DAYS: escapeHtml(days(limits.strangerCleanupDays)),
    DELETED_LINK_RECOVERY_DAYS: escapeHtml(days(limits.deletedLinkRecoveryDays)),
    DELETED_ACCOUNT_RECOVERY_DAYS: escapeHtml(days(limits.deletedAccountRecoveryDays)),
    APP_URL: escapeHtml(`https://${values.appHost}/`),
    APP_HOST: escapeHtml(values.appHost),
    SOURCE_URL: escapeHtml(sourceUrl),
    SOURCE_REPO: escapeHtml(sourceRepo),
    DEPLOY_GUIDE_URL: escapeHtml(`${sourceUrl}/blob/main/docs/deploy/README.md`),
    CONTACT_MESSAGE_DAYS: escapeHtml(days(limits.contactMessageDays)),
    YEAR: escapeHtml(String(values.year)),
  }
}

export type HtmlValues = Readonly<ReturnType<typeof htmlValues>>

export function pageContext(file: string, values: SiteValues): PageContext {
  return {
    file,
    values,
    link: { domain: values.domain, appHost: values.appHost },
    html: htmlValues(values),
    sourceUrl: sourceUrlOf(values),
    indexed: sitePages({ mcpPublished: values.mcp !== undefined }).some((p) => p.file === file),
  }
}

export function renderSite(dir: string, values: SiteValues): Map<string, string> {
  const files = readSiteFiles(dir)
  const html = htmlValues(values)

  let analyticsPolicy = ''
  if (values.googleAnalyticsId) {
    const partial = files.get(ANALYTICS_POLICY_PARTIAL)
    if (partial === undefined) throw new Error(`Missing partial: ${ANALYTICS_POLICY_PARTIAL}`)
    analyticsPolicy = partial
  }

  const rendered = new Map<string, string>()
  for (const [key, body] of files) {
    if (key.startsWith(`${PARTIALS_DIR}/`) || key === SITE_CSS_SOURCE) continue
    if (key === MCP_PAGE && values.mcp === undefined) continue
    rendered.set(
      key,
      isPage(key)
        ? renderPage(body, pageContext(key, values), analyticsPolicy)
        : fillValues(body, html),
    )
  }
  for (const { file } of sitePages({ mcpPublished: values.mcp !== undefined })) {
    const page = rendered.get(file)
    if (page !== undefined) {
      rendered.set(file.replace(/\.html$/, '.md'), pageMarkdown(page, file, values))
    }
  }
  if (values.mcp !== undefined) {
    for (const [key, body] of discoveryFiles({ domain: values.domain, mcpHost: values.mcp.host })) {
      rendered.set(key, body)
    }
  }
  const cssSource = join(dir, SITE_CSS_SOURCE)
  if (existsSync(cssSource)) rendered.set('assets/site.css', compileTailwindCss(cssSource))
  return rendered
}

export class SiteBucket extends Construct {
  readonly bucket: s3.Bucket

  constructor(scope: Construct, id: string) {
    super(scope, id)
    this.bucket = new s3.Bucket(this, 'Bucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    })
    acknowledge(this.bucket, {
      rule: 'S1',
      reason:
        'Private bucket served only through CloudFront with origin access control; viewer requests are logged at CloudFront.',
    })
  }
}
