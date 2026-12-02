import { readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import * as s3 from 'aws-cdk-lib/aws-s3'
import { Construct } from 'constructs'

export const SITE_DIR = fileURLToPath(new URL('../site', import.meta.url))

export const TEXT_EXTENSIONS: ReadonlySet<string> = new Set(['.html', '.css', '.svg', '.txt'])

export function renderSite(dir: string, siteName: string): Map<string, string> {
  const files = new Map<string, string>()
  const dot = siteName.lastIndexOf('.')
  const label = dot === -1 ? siteName : siteName.slice(0, dot)
  const tld = dot === -1 ? '' : siteName.slice(dot)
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
    files.set(
      key,
      readFileSync(path, 'utf8')
        .replaceAll('{{SITE_NAME}}', siteName)
        .replaceAll('{{SITE_LABEL}}', label)
        .replaceAll('{{SITE_TLD}}', tld),
    )
  }
  return files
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
