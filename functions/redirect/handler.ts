import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'
import { errorName } from '../../src/shared/error-name.js'
import { codeFromPath } from '../../src/shared/link-code.js'
import { linkKey, type LinkItem } from '../../src/shared/link-item.js'
import { linkOutcome, type OwnerState } from '../../src/shared/link-state.js'
import {
  FAVICON_ASSET,
  markdownPath,
  robotsTxt,
  routeForPath,
  type RouteOptions,
  sitemapXml,
  type SiteRoute,
  type SitePageFile,
} from '../../src/shared/site-pages.js'
import { memberKey } from '../../src/shared/table-keys.js'
import { TtlCache } from './cache.js'

export type GetLink = (code: string) => Promise<LinkItem | undefined>
export type GetOwner = (ownerId: string) => Promise<OwnerState>
export type PageName = string
export type GetPage = (key: string) => Promise<string | undefined>

type Result = APIGatewayProxyStructuredResultV2

export interface RedirectDeps {
  routes: RouteOptions
  allowAiTraining: boolean
  getLink: GetLink
  getOwner: GetOwner
  getPage: GetPage
  lastmod?: Readonly<Record<string, string>>
  linkCache?: TtlCache<LinkItem | null>
  ownerCache?: TtlCache<OwnerState>
}

const LINK_TTL_SECONDS = 60
const PAGE_TTL_MS = 300_000
const MAX_LINK_CACHE_ENTRIES = 5000
const OWNER_TTL_SECONDS = 60
const MAX_OWNER_CACHE_ENTRIES = 5000
const MAX_PAGE_CACHE_ENTRIES = 32
const SDK_CLIENT_OPTIONS = { maxAttempts: 2, requestHandler: { requestTimeout: 1000 } }
const SITE_PAGE_CACHE = 'public, max-age=300, s-maxage=300'

const TEXT_CACHE = 'public, max-age=3600, s-maxage=3600'

function textFile(contentType: string, body: string): Result {
  return {
    statusCode: 200,
    headers: { 'content-type': contentType, 'cache-control': TEXT_CACHE },
    body,
  }
}

const FALLBACK_TEXT: Record<SitePageFile, string> = {
  'index.html': 'Page not available',
  '404.html': 'Link not found',
  'link-disabled.html': 'Link disabled',
  'link-removed.html': 'Link removed',
  'about.html': 'Page not available',
  'contact.html': 'Page not available',
  'terms.html': 'Page not available',
  'privacy.html': 'Page not available',
  'mcp.html': 'Page not available',
}

function edgeCache(seconds: number): string {
  return `s-maxage=${seconds}, max-age=0, stale-if-error=0`
}

function secondsLeft(remainingMs: number): number {
  return Math.max(1, Math.ceil(remainingMs / 1000))
}

function unavailable(): Result {
  return {
    statusCode: 503,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    body: 'Temporarily unavailable',
  }
}

export function asLinkItem(item: Record<string, unknown> | undefined): LinkItem | undefined {
  if (!item || typeof item.code !== 'string' || typeof item.status !== 'string') return undefined
  return item as unknown as LinkItem
}

const DEFAULT_FALLBACK = 'Page not available'

function fallbackText(key: string): string {
  return Object.hasOwn(FALLBACK_TEXT, key) ? FALLBACK_TEXT[key as SitePageFile] : DEFAULT_FALLBACK
}

function fallbackPage(statusCode: number, key: string): Result {
  const text = fallbackText(key)
  return {
    statusCode,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    },
    body: `<!doctype html><title>${text}</title><p>${text}</p>`,
  }
}

function pageLinkHeader(route: SiteRoute, mcpPublished: boolean): string {
  const parts = [
    '</sitemap.xml>; rel="sitemap"',
    `<${markdownPath(route.path)}>; rel="alternate"; type="text/markdown"`,
  ]
  if (mcpPublished) {
    parts.push('</.well-known/api-catalog>; rel="api-catalog"', '</mcp>; rel="service-doc"')
  }
  return parts.join(', ')
}

async function routeResponse(route: SiteRoute, deps: RedirectDeps): Promise<Result> {
  const body = await deps.getPage(route.key)
  if (body === undefined)
    return route.kind === 'page' ? fallbackPage(200, route.key) : unavailable()
  switch (route.kind) {
    case 'page':
      return {
        statusCode: 200,
        headers: {
          'content-type': route.contentType,
          'x-content-type-options': 'nosniff',
          'cache-control': SITE_PAGE_CACHE,
          vary: 'Accept',
          link: pageLinkHeader(route, deps.routes.mcpPublished),
        },
        body,
      }
    case 'markdown':
      return {
        statusCode: 200,
        headers: {
          'content-type': route.contentType,
          'x-content-type-options': 'nosniff',
          'cache-control': SITE_PAGE_CACHE,
          vary: 'Accept',
          link: `<${route.path === '/index.md' ? '/' : route.path.replace(/\.md$/, '')}>; rel="canonical"`,
        },
        body,
      }
    case 'discovery':
      return {
        statusCode: 200,
        headers: {
          'content-type': route.contentType,
          'x-content-type-options': 'nosniff',
          'cache-control': TEXT_CACHE,
          'access-control-allow-origin': '*',
        },
        body,
      }
  }
}

async function htmlPage(
  getPage: GetPage,
  statusCode: number,
  name: PageName,
  cacheControl: string,
): Promise<Result> {
  const body = await getPage(name)
  if (body === undefined) return fallbackPage(statusCode, name)
  return {
    statusCode,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'cache-control': cacheControl,
    },
    body,
  }
}

async function linkResponse(
  link: LinkItem | null,
  owner: OwnerState,
  getPage: GetPage,
  cacheControl: string,
): Promise<Result> {
  const outcome = linkOutcome(link, owner)
  switch (outcome.kind) {
    case 'not_found':
      return htmlPage(getPage, 404, '404.html', cacheControl)
    case 'disabled':
      return htmlPage(getPage, 410, 'link-disabled.html', cacheControl)
    case 'removed':
      return htmlPage(getPage, 410, 'link-removed.html', cacheControl)
    case 'redirect':
      return {
        statusCode: 302,
        headers: { location: outcome.location, 'cache-control': cacheControl },
      }
  }
}

export function ownerState(item: Record<string, unknown> | undefined): OwnerState {
  const status = item?.status
  return status === 'active' || status === 'blocked' || status === 'deleted' ? status : 'unknown'
}

export function createHandler(
  deps: RedirectDeps,
): (event: APIGatewayProxyEventV2) => Promise<Result> {
  const { getLink, getOwner, getPage } = deps
  const linkCache =
    deps.linkCache ?? new TtlCache<LinkItem | null>(LINK_TTL_SECONDS * 1000, MAX_LINK_CACHE_ENTRIES)
  const ownerCache =
    deps.ownerCache ?? new TtlCache<OwnerState>(OWNER_TTL_SECONDS * 1000, MAX_OWNER_CACHE_ENTRIES)

  return async (event) => {
    const method = event.requestContext.http.method
    if (method !== 'GET' && method !== 'HEAD') {
      return { statusCode: 405, headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' } }
    }

    const path = event.rawPath
    const route = routeForPath(path, deps.routes)
    if (route) return routeResponse(route, deps)
    if (path === '/favicon.ico') {
      return {
        statusCode: 301,
        headers: { location: FAVICON_ASSET, 'cache-control': 'public, max-age=86400' },
      }
    }
    if (path === '/robots.txt') {
      const robots = robotsTxt({ ...deps.routes, allowAiTraining: deps.allowAiTraining })
      return textFile('text/plain; charset=utf-8', robots)
    }
    if (path === '/sitemap.xml') {
      return textFile('application/xml; charset=utf-8', sitemapXml(deps.routes, deps.lastmod))
    }

    const code = codeFromPath(path)
    if (code === null) return htmlPage(getPage, 404, '404.html', edgeCache(LINK_TTL_SECONDS))

    let link: LinkItem | null
    let seconds: number
    const cachedLink = linkCache.get(code)
    if (cachedLink) {
      link = cachedLink.value
      seconds = secondsLeft(cachedLink.remainingMs)
    } else {
      try {
        link = (await getLink(code)) ?? null
      } catch (error) {
        console.error('Link lookup failed', { code, error: errorName(error) })
        return unavailable()
      }
      linkCache.set(code, link)
      seconds = LINK_TTL_SECONDS
    }

    let owner: OwnerState = 'unknown'
    if (link && link.status !== 'removed' && typeof link.ownerId === 'string') {
      const ownerId = link.ownerId
      const cachedOwner = ownerCache.get(ownerId)
      if (cachedOwner) {
        owner = cachedOwner.value
        seconds = Math.min(seconds, secondsLeft(cachedOwner.remainingMs))
      } else {
        try {
          owner = await getOwner(ownerId)
        } catch (error) {
          console.error('Owner lookup failed', { code, error: errorName(error) })
          return unavailable()
        }
        ownerCache.set(ownerId, owner)
        seconds = Math.min(seconds, OWNER_TTL_SECONDS)
      }
    }

    return linkResponse(link, owner, getPage, edgeCache(seconds))
  }
}

let documentClient: DynamoDBDocumentClient | undefined

function dynamoClient(): DynamoDBDocumentClient {
  documentClient ??= DynamoDBDocumentClient.from(new DynamoDBClient(SDK_CLIENT_OPTIONS))
  return documentClient
}

function dynamoGetLink(tableName: string): GetLink {
  return async (code) => {
    const result = await dynamoClient().send(
      new GetCommand({ TableName: tableName, Key: linkKey(code), ConsistentRead: true }),
    )
    return asLinkItem(result.Item)
  }
}

function dynamoGetOwner(tableName: string): GetOwner {
  return async (ownerId) => {
    const result = await dynamoClient().send(
      new GetCommand({
        TableName: tableName,
        Key: memberKey(ownerId),
        ConsistentRead: true,
        ProjectionExpression: '#s',
        ExpressionAttributeNames: { '#s': 'status' },
      }),
    )
    return ownerState(result.Item)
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
      console.error('Page read failed', { name, error: errorName(error) })
      return undefined
    }
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

function requireFlag(name: string): boolean {
  const value = requireEnv(name)
  if (value !== 'true' && value !== 'false') {
    throw new Error(`Environment variable ${name} must be 'true' or 'false'`)
  }
  return value === 'true'
}

const LASTMOD_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function readLastmod(): Record<string, string> | undefined {
  const raw = process.env.SITE_LASTMOD
  if (!raw) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = null
  }
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    Object.values(parsed).every((v) => typeof v === 'string' && LASTMOD_PATTERN.test(v))
  ) {
    return parsed as Record<string, string>
  }
  console.error('Invalid SITE_LASTMOD')
  return undefined
}

let liveHandler: ((event: APIGatewayProxyEventV2) => Promise<Result>) | undefined

export const handler = (event: APIGatewayProxyEventV2): Promise<Result> => {
  if (!liveHandler) {
    const table = requireEnv('TABLE_NAME')
    liveHandler = createHandler({
      routes: { domain: requireEnv('SITE_DOMAIN'), mcpPublished: requireFlag('MCP_PUBLISHED') },
      allowAiTraining: requireFlag('ALLOW_AI_TRAINING'),
      getLink: dynamoGetLink(table),
      getOwner: dynamoGetOwner(table),
      getPage: s3GetPage(requireEnv('SITE_BUCKET')),
      lastmod: readLastmod(),
    })
  }
  return liveHandler(event)
}
