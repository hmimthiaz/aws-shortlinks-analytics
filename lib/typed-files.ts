import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import type * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import type * as logs from 'aws-cdk-lib/aws-logs'
import type * as s3 from 'aws-cdk-lib/aws-s3'
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment'
import type { Construct } from 'constructs'
import { acknowledgeBucketDeployment } from './nag.js'

export const BINARY_DIRS = ['assets/fonts/', 'assets/brand/', 'assets/custom/'] as const

export const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
}

const EMPTY_MARKER = '.typed-files-empty'

export interface TypedFilesProps {
  bucket: s3.IBucket
  prefix?: string
  files: ReadonlyMap<string, Buffer>
  extensions?: readonly string[]
  dirs: readonly string[]
  cacheControl: string
  logGroup: logs.ILogGroup
  distribution?: cloudfront.IDistribution
  distributionPaths?: string[]
  prune?: boolean
}

function pascal(ext: string): string {
  return ext.charAt(1).toUpperCase() + ext.slice(2)
}

function groupByExtension(files: ReadonlyMap<string, Buffer>): Map<string, Map<string, Buffer>> {
  const groups = new Map<string, Map<string, Buffer>>()
  for (const [key, body] of files) {
    const ext = extname(key).toLowerCase()
    if (!Object.hasOwn(CONTENT_TYPES, ext)) throw new Error(`No content type for ${key}`)
    const group = groups.get(ext) ?? new Map<string, Buffer>()
    group.set(key, body)
    groups.set(ext, group)
  }
  return groups
}

function stage(files: ReadonlyMap<string, Buffer>): string {
  const dir = mkdtempSync(join(tmpdir(), 'typed-files-'))
  writeFileSync(join(dir, EMPTY_MARKER), '')
  for (const [key, body] of files) {
    const path = join(dir, key)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
  }
  return dir
}

export function deployTypedFiles(
  scope: Construct,
  idPrefix: string,
  props: TypedFilesProps,
): s3deploy.BucketDeployment[] {
  const groups = groupByExtension(props.files)
  const extensions = props.extensions ?? Object.keys(CONTENT_TYPES)
  return extensions.map((ext) => {
    const contentType = CONTENT_TYPES[ext]
    if (contentType === undefined) throw new Error(`No content type for ${ext}`)
    const deployment = new s3deploy.BucketDeployment(scope, `${idPrefix}${pascal(ext)}`, {
      destinationBucket: props.bucket,
      destinationKeyPrefix: props.prefix,
      sources: [s3deploy.Source.asset(stage(groups.get(ext) ?? new Map()))],
      exclude: ['*'],
      include: props.dirs.map((d) => `${d}*${ext}`),
      contentType,
      cacheControl: [s3deploy.CacheControl.fromString(props.cacheControl)],
      prune: props.prune ?? true,
      logGroup: props.logGroup,
      distribution: props.distribution,
      distributionPaths: props.distributionPaths,
    })
    acknowledgeBucketDeployment(deployment)
    return deployment
  })
}
