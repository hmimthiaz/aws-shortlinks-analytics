import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'
import { codeFromPath } from '../../src/shared/link-code.js'
import { linkKey, type LinkItem } from '../../src/shared/link-item.js'
import { TtlCache } from './cache.js'

export type GetLink = (code: string) => Promise<LinkItem | undefined>
export type PageName =
  | 'index.html'
  | '404.html'
  | 'link-disabled.html'
  | 'link-removed.html'
  | 'terms.html'
  | 'privacy.html'
export type GetPage = (name: PageName) => Promise<string>

type Result = APIGatewayProxyStructuredResultV2

const LINK_TTL_SECONDS = 60
const PAGE_TTL_MS = 300_000
const MAX_LINK_CACHE_ENTRIES = 5000
const MAX_PAGE_CACHE_ENTRIES = 10
const SDK_CLIENT_OPTIONS = { maxAttempts: 2, requestHandler: { requestTimeout: 1000 } }
const ROBOTS_TXT =
  'User-agent: *\nAllow: /$\nAllow: /site/\nAllow: /terms$\nAllow: /privacy$\nDisallow: /\n'
const SITE_PAGE_CACHE = 'public, max-age=300, s-maxage=300'
const SITE_PAGES: Readonly<Record<string, PageName>> = {
  '/': 'index.html',
  '/terms': 'terms.html',
  '/privacy': 'privacy.html',
}

const FALLBACK_TEXT: Record<PageName, string> = {
  'index.html': 'Page not available',
  '404.html': 'Link not found',
  'link-disabled.html': 'Link disabled',
  'link-removed.html': 'Link removed',
  'terms.html': 'Page not available',
  'privacy.html': 'Page not available',
}

function edgeCache(seconds: number): string {
  return `s-maxage=${seconds}, max-age=0, stale-if-error=0`
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

export function asLinkItem(item: Record<string, unknown> | undefined): LinkItem | undefined {
  if (!item || typeof item.code !== 'string' || typeof item.status !== 'string') return undefined
  return item as unknown as LinkItem
}

async function htmlPage(
  getPage: GetPage,
  statusCode: number,
  name: PageName,
  cacheControl: string,
): Promise<Result> {
  return {
    statusCode,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'cache-control': cacheControl,
    },
    body: await getPage(name),
  }
}

async function linkResponse(
  link: LinkItem | null,
  getPage: GetPage,
  cacheControl: string,
): Promise<Result> {
  if (!link) return htmlPage(getPage, 404, '404.html', cacheControl)
  if (link.status === 'disabled') return htmlPage(getPage, 410, 'link-disabled.html', cacheControl)
  if (link.status === 'active' && link.destination && isHttpUrl(link.destination)) {
    return {
      statusCode: 302,
      headers: { location: link.destination, 'cache-control': cacheControl },
    }
  }
  return htmlPage(getPage, 410, 'link-removed.html', cacheControl)
}

export function createHandler(
  getLink: GetLink,
  getPage: GetPage,
  cache: TtlCache<LinkItem | null> = new TtlCache(LINK_TTL_SECONDS * 1000, MAX_LINK_CACHE_ENTRIES),
): (event: APIGatewayProxyEventV2) => Promise<Result> {
  return async (event) => {
    const method = event.requestContext.http.method
    if (method !== 'GET' && method !== 'HEAD') {
      return { statusCode: 405, headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' } }
    }

    const path = event.rawPath
    const sitePage = Object.hasOwn(SITE_PAGES, path) ? SITE_PAGES[path] : undefined
    if (sitePage) return htmlPage(getPage, 200, sitePage, SITE_PAGE_CACHE)
    if (path === '/robots.txt') {
      return {
        statusCode: 200,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'public, max-age=3600, s-maxage=3600',
        },
        body: ROBOTS_TXT,
      }
    }

    const code = codeFromPath(path)
    if (code === null) return htmlPage(getPage, 404, '404.html', edgeCache(LINK_TTL_SECONDS))

    const cached = cache.get(code)
    if (cached) {
      const secondsLeft = Math.max(1, Math.ceil(cached.remainingMs / 1000))
      return linkResponse(cached.value, getPage, edgeCache(secondsLeft))
    }

    let link: LinkItem | null
    try {
      link = (await getLink(code)) ?? null
    } catch (error) {
      console.error('Link lookup failed', { code, error })
      return {
        statusCode: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
        body: 'Temporarily unavailable',
      }
    }
    cache.set(code, link)
    return linkResponse(link, getPage, edgeCache(LINK_TTL_SECONDS))
  }
}

export function dynamoGetLink(tableName: string): GetLink {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient(SDK_CLIENT_OPTIONS))
  return async (code) => {
    const result = await client.send(
      new GetCommand({ TableName: tableName, Key: linkKey(code), ConsistentRead: true }),
    )
    return asLinkItem(result.Item)
  }
}

function s3ReadObject(bucket: string): (key: string) => Promise<string> {
  const client = new S3Client(SDK_CLIENT_OPTIONS)
  return async (key) => {
    const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
    if (!result.Body) throw new Error(`Empty body for ${key}`)
    return result.Body.transformToString()
  }
}

export function s3GetPage(
  bucket: string,
  readObject: (key: string) => Promise<string> = s3ReadObject(bucket),
  now: () => number = Date.now,
): GetPage {
  const pages = new TtlCache<string>(PAGE_TTL_MS, MAX_PAGE_CACHE_ENTRIES, now)
  return async (name) => {
    const cached = pages.get(name)
    if (cached) return cached.value
    try {
      const body = await readObject(`site/${name}`)
      pages.set(name, body)
      return body
    } catch (error) {
      console.error('Page read failed', { name, error })
      const text = FALLBACK_TEXT[name]
      return `<!doctype html><title>${text}</title><p>${text}</p>`
    }
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

let liveHandler: ((event: APIGatewayProxyEventV2) => Promise<Result>) | undefined

export const handler = (event: APIGatewayProxyEventV2): Promise<Result> => {
  liveHandler ??= createHandler(
    dynamoGetLink(requireEnv('TABLE_NAME')),
    s3GetPage(requireEnv('SITE_BUCKET')),
  )
  return liveHandler(event)
}
