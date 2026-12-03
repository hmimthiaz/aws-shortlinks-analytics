import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import * as s3 from 'aws-cdk-lib/aws-s3'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import type { LoadedSite } from '../config/site-load.js'
import { days } from '../src/mail/templates.js'
import { canonicalPath } from '../src/shared/site-pages.js'
import { siteHosts } from './naming.js'
import { acknowledge } from './nag.js'
import { escapeHtml } from './site/html.js'
import { fillIcons } from './site/icons.js'
import { decorateExternalLinks } from './site/inline.js'
import { SECTIONS, type PageContext } from './site/sections.js'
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
  site: LoadedSite
  year: number
}

export function siteValuesFromConfig(
  config: DeployConfig,
  site: LoadedSite,
  year: number,
): SiteValues {
  return {
    domain: config.domain,
    contactEmail: config.contactEmail,
    operatorName: config.operatorName,
    googleAnalyticsId: config.googleAnalyticsId,
    mailDomain: `${config.mailSubdomain}.${config.domain}`,
    limits: config.limits,
    appHost: siteHosts(config.domain, config.subdomains).app,
    invitesEnabled: config.invitesEnabled,
    emailsEnabled: config.emailsEnabled,
    passUtmTags: config.passUtmTags,
    ...(config.recaptcha?.publishForm
      ? { contactForm: { siteKey: config.recaptcha.siteKey } }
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

function readSiteFiles(dir: string): Map<string, string> {
  const files = new Map<string, string>()
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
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
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const path = join(entry.parentPath, entry.name)
      files.set(siteKey(dir, path), readFileSync(path))
    }
  }
  for (const image of values.site.images.values()) {
    files.set(`assets/custom/${image.name}`, image.bytes)
  }
  files.set('assets/brand/site.webmanifest', Buffer.from(webManifest(values.domain)))
  return files
}

function fillSections(html: string, ctx: PageContext): string {
  return html.replace(/\{\{SECTION:([^}]+)\}\}/g, (_match, name: string) => {
    const section = Object.hasOwn(SECTIONS, name) ? SECTIONS[name] : undefined
    if (!section) throw new Error(`Unknown section ${name} in ${ctx.file}`)
    return section(ctx)
  })
}

function assertFilled(html: string, file: string): string {
  const leftover = /\{\{[^}]*\}\}|\{\{/.exec(html)
  if (leftover) throw new Error(`Unfilled placeholder ${leftover[0]} in ${file}`)
  return html
}

function isPage(key: string): boolean {
  return key.endsWith('.html') && !key.includes('/')
}

export function renderSite(dir: string, values: SiteValues): Map<string, string> {
  const files = readSiteFiles(dir)
  const { domain, googleAnalyticsId: gaId, limits } = values
  const label = domainLabel(domain)
  const tld = domain.slice(label.length)
  const link = { domain, appHost: values.appHost }
  const appUrl = `https://${values.appHost}/`
  const sourceUrl = values.site.content.sourceUrl ?? DEFAULT_SOURCE_URL
  const readmeUrl = `${sourceUrl}/blob/main/README.md`
  const fill = (text: string): string =>
    text
      .replaceAll('{{SITE_NAME}}', escapeHtml(domain))
      .replaceAll('{{SITE_LABEL}}', escapeHtml(label))
      .replaceAll('{{SITE_TLD}}', escapeHtml(tld))
      .replaceAll('{{CONTACT_EMAIL}}', escapeHtml(values.contactEmail))
      .replaceAll('{{OPERATOR_NAME}}', escapeHtml(values.operatorName))
      .replaceAll('{{MAIL_DOMAIN}}', escapeHtml(values.mailDomain))
      .replaceAll('{{INVITE_EXPIRY_DAYS}}', escapeHtml(days(limits.inviteExpiryDays)))
      .replaceAll('{{INVITE_MEMORY_DAYS}}', escapeHtml(days(limits.inviteMemoryDays)))
      .replaceAll('{{PENDING_REQUEST_DAYS}}', escapeHtml(days(limits.pendingRequestDays)))
      .replaceAll('{{REJECTION_COOLDOWN_DAYS}}', escapeHtml(days(limits.rejectionCooldownDays)))
      .replaceAll('{{STRANGER_CLEANUP_DAYS}}', escapeHtml(days(limits.strangerCleanupDays)))
      .replaceAll(
        '{{DELETED_LINK_RECOVERY_DAYS}}',
        escapeHtml(days(limits.deletedLinkRecoveryDays)),
      )
      .replaceAll(
        '{{DELETED_ACCOUNT_RECOVERY_DAYS}}',
        escapeHtml(days(limits.deletedAccountRecoveryDays)),
      )
      .replaceAll('{{APP_URL}}', escapeHtml(appUrl))
      .replaceAll('{{SOURCE_URL}}', escapeHtml(sourceUrl))
      .replaceAll('{{README_URL}}', escapeHtml(readmeUrl))
      .replaceAll('{{CONTACT_MESSAGE_DAYS}}', escapeHtml(days(limits.contactMessageDays)))
      .replaceAll('{{YEAR}}', escapeHtml(String(values.year)))

  let analytics = ''
  let cookieSettings = ''
  let analyticsPolicy = ''
  if (gaId) {
    const partial = files.get(ANALYTICS_POLICY_PARTIAL)
    if (partial === undefined) throw new Error(`Missing partial: ${ANALYTICS_POLICY_PARTIAL}`)
    analytics = `<script src="/site/assets/consent.js" data-ga-id="${escapeHtml(gaId)}" defer></script>`
    cookieSettings =
      '<button type="button" class="link" data-cookie-settings>Cookie settings</button>'
    analyticsPolicy = fill(partial)
  }

  const rendered = new Map<string, string>()
  for (const [key, body] of files) {
    if (key.startsWith(`${PARTIALS_DIR}/`) || key === SITE_CSS_SOURCE) continue
    if (!isPage(key)) {
      rendered.set(key, fill(body))
      continue
    }
    const canonical = canonicalPath(key)
    const ctx: PageContext = {
      file: key,
      values,
      link,
      appUrl,
      sourceUrl,
      readmeUrl,
      indexed: canonical !== undefined,
    }
    const filled = fill(fillSections(body, ctx))
      .replaceAll(
        '{{CANONICAL_URL}}',
        canonical === undefined ? '' : escapeHtml(`https://${domain}${canonical}`),
      )
      .replaceAll('{{ANALYTICS}}', analytics)
      .replaceAll('{{COOKIE_SETTINGS}}', cookieSettings)
      .replaceAll('{{ANALYTICS_POLICY}}', analyticsPolicy)
    rendered.set(key, assertFilled(decorateExternalLinks(fillIcons(filled), link), key))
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
