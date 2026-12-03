export type SitePageFile =
  | 'index.html'
  | 'about.html'
  | 'contact.html'
  | 'terms.html'
  | 'privacy.html'
  | '404.html'
  | 'link-disabled.html'
  | 'link-removed.html'

export interface SitePage {
  path: string
  file: SitePageFile
}

export const SITE_PAGES: readonly SitePage[] = [
  { path: '/', file: 'index.html' },
  { path: '/about', file: 'about.html' },
  { path: '/contact', file: 'contact.html' },
  { path: '/terms', file: 'terms.html' },
  { path: '/privacy', file: 'privacy.html' },
]

export const FAVICON_ASSET = '/site/assets/brand/favicon.ico'

export function pageForPath(path: string): SitePageFile | undefined {
  return SITE_PAGES.find((page) => page.path === path)?.file
}

export function canonicalPath(file: string): string | undefined {
  return SITE_PAGES.find((page) => page.file === file)?.path
}

export function robotsTxt(domain: string): string {
  const pages = SITE_PAGES.map(({ path }) => `Allow: ${path === '/' ? '/$' : `${path}$`}`)
  return [
    'User-agent: *',
    ...pages,
    'Allow: /sitemap.xml$',
    'Allow: /favicon.ico$',
    'Allow: /site/',
    'Disallow: /site/*.html',
    'Disallow: /',
    '',
    `Sitemap: https://${domain}/sitemap.xml`,
    '',
  ].join('\n')
}

export function sitemapXml(domain: string, lastmod: Readonly<Record<string, string>> = {}): string {
  const urls = SITE_PAGES.map(({ path }) => {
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

export function invalidationPaths(): string[] {
  return [
    '/site/*',
    ...SITE_PAGES.map((page) => page.path),
    '/sitemap.xml',
    '/robots.txt',
    '/favicon.ico',
  ]
}
