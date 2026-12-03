import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { imageSize, type ImageKind } from '../lib/site/image-size.js'
import { siteContentSchema, type Block, type SiteContent } from './site-schema.js'

const DEFAULT_SITE_PATH = 'config/site.json'
const ASSETS_FOLDER = 'site-assets'
const MAX_FILES = 20
const MAX_BYTES = 1_048_576

const KINDS: Record<string, { kind: ImageKind; contentType: string }> = {
  png: { kind: 'png', contentType: 'image/png' },
  jpg: { kind: 'jpeg', contentType: 'image/jpeg' },
  jpeg: { kind: 'jpeg', contentType: 'image/jpeg' },
  webp: { kind: 'webp', contentType: 'image/webp' },
  avif: { kind: 'avif', contentType: 'image/avif' },
}

export interface SiteImage {
  name: string
  bytes: Buffer
  width: number
  height: number
  contentType: string
}

export interface LoadedSite {
  content: SiteContent
  images: ReadonlyMap<string, SiteImage>
  updatedAt?: string
}

export const NEUTRAL_SITE: LoadedSite = { content: {}, images: new Map() }

export function sitePath(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.SHORTLINKS_SITE ?? DEFAULT_SITE_PATH)
}

function invalid(path: string, field: string, message: string): never {
  throw new Error(`Invalid site content ${path}:\n  ${field}: ${message}`)
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (isMissing(error)) return undefined
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Cannot read site content ${path}: ${reason}.`, { cause: error })
  }
}

interface Reference {
  field: string
  name: string
}

function blockReferences(blocks: readonly Block[] | undefined, prefix: string): Reference[] {
  const refs: Reference[] = []
  blocks?.forEach((block, index) => {
    if (block.type === 'image') refs.push({ field: `${prefix}.${index}.src`, name: block.src })
  })
  return refs
}

function references(content: SiteContent): Reference[] {
  const refs: Reference[] = []
  if (content.operator?.photo) refs.push({ field: 'operator.photo', name: content.operator.photo })
  if (content.socialImage) refs.push({ field: 'socialImage', name: content.socialImage })
  refs.push(
    ...blockReferences(content.about?.blocks, 'about.blocks'),
    ...blockReferences(content.legal?.terms?.extraBlocks, 'legal.terms.extraBlocks'),
    ...blockReferences(content.legal?.privacy?.extraBlocks, 'legal.privacy.extraBlocks'),
  )
  return refs
}

function listAssets(folder: string): string[] {
  try {
    return readdirSync(folder).filter((file) => file !== '.gitkeep')
  } catch (error) {
    if (isMissing(error)) return []
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Cannot read site content ${folder}: ${reason}.`, { cause: error })
  }
}

function loadImages(
  path: string,
  content: SiteContent,
  folder: string,
): ReadonlyMap<string, SiteImage> {
  const files = new Set(listAssets(folder))
  if (files.size > MAX_FILES) invalid(path, ASSETS_FOLDER, `holds more than ${MAX_FILES} files`)
  const images = new Map<string, SiteImage>()
  for (const { field, name } of references(content)) {
    if (images.has(name)) continue
    if (!files.has(name)) invalid(path, field, 'file not found in config/site-assets/')
    const bytes = readFileSync(join(folder, name))
    if (bytes.length > MAX_BYTES) invalid(path, field, 'larger than 1 MB')
    const type = KINDS[extname(name).slice(1).toLowerCase()]
    if (!type) invalid(path, field, 'not a readable image')
    try {
      const { width, height } = imageSize(bytes, type.kind)
      images.set(name, { name, bytes, width, height, contentType: type.contentType })
    } catch {
      invalid(path, field, `not a readable ${type.kind} image`)
    }
  }
  return images
}

export function loadSiteContent(path = sitePath()): LoadedSite {
  const raw = readJson(path)
  if (raw === undefined) return NEUTRAL_SITE
  const result = siteContentSchema.safeParse(raw)
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`,
    )
    throw new Error(`Invalid site content ${path}:\n${lines.join('\n')}`)
  }
  const images = loadImages(path, result.data, join(dirname(path), ASSETS_FOLDER))
  const updatedAt = statSync(path).mtime.toISOString().slice(0, 10)
  return { content: result.data, images, updatedAt }
}
