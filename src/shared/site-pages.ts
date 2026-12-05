export type SitePageFile =
  | 'index.html'
  | 'about.html'
  | 'contact.html'
  | 'terms.html'
  | 'privacy.html'
  | 'mcp.html'
  | '404.html'
  | 'link-disabled.html'
  | 'link-removed.html'

export interface SitePage {
  path: string
  file: SitePageFile
}

const BASE_PAGES: readonly SitePage[] = [
  { path: '/', file: 'index.html' },
  { path: '/about', file: 'about.html' },
  { path: '/contact', file: 'contact.html' },
  { path: '/terms', file: 'terms.html' },
  { path: '/privacy', file: 'privacy.html' },
]

const MCP_PAGE: SitePage = { path: '/mcp', file: 'mcp.html' }

export interface RouteOptions {
  domain: string
  mcpPublished: boolean
}

export interface SiteRoute {
  path: string
  key: string
  contentType: string
  kind: 'page' | 'markdown' | 'discovery'
  file?: SitePageFile
}

const HTML_TYPE = 'text/html; charset=utf-8'
const MARKDOWN_TYPE = 'text/markdown; charset=utf-8'
const JSON_TYPE = 'application/json; charset=utf-8'
const LINKSET_TYPE = 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"'

export function sitePages(o: Pick<RouteOptions, 'mcpPublished'>): readonly SitePage[] {
  return o.mcpPublished ? [...BASE_PAGES, MCP_PAGE] : BASE_PAGES
}

export function markdownPath(pagePath: string): string {
  return pagePath === '/' ? '/index.md' : `${pagePath}.md`
}

const SKILL_SUFFIX = '-links'
const MAX_SKILL_NAME = 64

export function skillName(domain: string): string {
  const base = domain
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, MAX_SKILL_NAME - SKILL_SUFFIX.length)
    .replace(/^-+|-+$/g, '')
  return `${base}${SKILL_SUFFIX}`
}

function discoveryRoutes(domain: string): SiteRoute[] {
  const skill = skillName(domain)
  return [
    {
      path: '/.well-known/api-catalog',
      key: 'well-known/api-catalog.json',
      contentType: LINKSET_TYPE,
      kind: 'discovery',
    },
    {
      path: '/.well-known/mcp/server-card.json',
      key: 'well-known/mcp-server-card.json',
      contentType: JSON_TYPE,
      kind: 'discovery',
    },
    {
      path: '/.well-known/agent-skills/index.json',
      key: 'well-known/agent-skills/index.json',
      contentType: JSON_TYPE,
      kind: 'discovery',
    },
    {
      path: `/.well-known/agent-skills/${skill}/SKILL.md`,
      key: `well-known/agent-skills/${skill}/SKILL.md`,
      contentType: MARKDOWN_TYPE,
      kind: 'discovery',
    },
  ]
}

export function siteRoutes(o: RouteOptions): readonly SiteRoute[] {
  const pages = sitePages(o)
  const pageRoutes: SiteRoute[] = pages.map(({ path, file }) => ({
    path,
    key: file,
    contentType: HTML_TYPE,
    kind: 'page',
    file,
  }))
  const markdownRoutes: SiteRoute[] = pages.map(({ path, file }) => ({
    path: markdownPath(path),
    key: file.replace(/\.html$/, '.md'),
    contentType: MARKDOWN_TYPE,
    kind: 'markdown',
    file,
  }))
  return [...pageRoutes, ...markdownRoutes, ...(o.mcpPublished ? discoveryRoutes(o.domain) : [])]
}

export function routeForPath(path: string, o: RouteOptions): SiteRoute | undefined {
  return siteRoutes(o).find((route) => route.path === path)
}

export function robotsTxt(o: RouteOptions & { allowAiTraining: boolean }): string {
  const allows = siteRoutes(o).map(({ path }) => `Allow: ${path === '/' ? '/$' : `${path}$`}`)
  return [
    'User-agent: *',
    `Content-Signal: search=yes, ai-input=yes, ai-train=${o.allowAiTraining ? 'yes' : 'no'}`,
    ...allows,
    'Allow: /sitemap.xml$',
    'Allow: /favicon.ico$',
    'Allow: /site/',
    'Disallow: /site/*.html',
    'Disallow: /site/*.md',
    'Disallow: /',
    '',
    `Sitemap: https://${o.domain}/sitemap.xml`,
    '',
  ].join('\n')
}

export function sitemapXml(
  o: RouteOptions,
  lastmod: Readonly<Record<string, string>> = {},
): string {
  return urlset(o.domain, sitePages(o), lastmod)
}

export function invalidationPaths(o: Pick<RouteOptions, 'domain'>): string[] {
  return [
    '/site/*',
    ...siteRoutes({ domain: o.domain, mcpPublished: true }).map((route) => route.path),
    '/sitemap.xml',
    '/robots.txt',
    '/favicon.ico',
  ]
}

export const FAVICON_ASSET = '/site/assets/brand/favicon.ico'

export function canonicalPath(file: string): string | undefined {
  return sitePages({ mcpPublished: true }).find((page) => page.file === file)?.path
}

function urlset(
  domain: string,
  pages: readonly SitePage[],
  lastmod: Readonly<Record<string, string>>,
): string {
  const urls = pages.map(({ path }) => {
    const date = Object.hasOwn(lastmod, path) ? `<lastmod>${lastmod[path]}</lastmod>` : ''
    return `  <url><loc>https://${domain}${path}</loc>${date}</url>`
  })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n')
}
