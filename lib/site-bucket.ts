import { readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import * as s3 from 'aws-cdk-lib/aws-s3'
import { Construct } from 'constructs'

export const SITE_DIR = fileURLToPath(new URL('../site', import.meta.url))

export const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.html',
  '.css',
  '.svg',
  '.txt',
  '.js',
])

const PARTIALS_DIR = 'partials'
const ANALYTICS_POLICY_PARTIAL = 'partials/analytics-policy.html'

export interface SiteValues {
  domain: string
  contactEmail: string
  operatorName: string
  googleAnalyticsId?: string
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function readSiteFiles(dir: string): Map<string, string> {
  const files = new Map<string, string>()
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    if (!TEXT_EXTENSIONS.has(extname(path))) {
      throw new Error(`Unsupported site file type: ${path}`)
    }
    const key = path
      .slice(dir.length + 1)
      .split('\\')
      .join('/')
    files.set(key, readFileSync(path, 'utf8'))
  }
  return files
}

export function renderSite(dir: string, values: SiteValues): Map<string, string> {
  const files = readSiteFiles(dir)
  const { domain, googleAnalyticsId: gaId } = values
  const dot = domain.lastIndexOf('.')
  const label = dot === -1 ? domain : domain.slice(0, dot)
  const tld = dot === -1 ? '' : domain.slice(dot)
  const fill = (text: string): string =>
    text
      .replaceAll('{{SITE_NAME}}', escapeHtml(domain))
      .replaceAll('{{SITE_LABEL}}', escapeHtml(label))
      .replaceAll('{{SITE_TLD}}', escapeHtml(tld))
      .replaceAll('{{CONTACT_EMAIL}}', escapeHtml(values.contactEmail))
      .replaceAll('{{OPERATOR_NAME}}', escapeHtml(values.operatorName))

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
    if (key.startsWith(`${PARTIALS_DIR}/`)) continue
    rendered.set(
      key,
      fill(body)
        .replaceAll('{{ANALYTICS}}', analytics)
        .replaceAll('{{COOKIE_SETTINGS}}', cookieSettings)
        .replaceAll('{{ANALYTICS_POLICY}}', analyticsPolicy),
    )
  }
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
  }
}
