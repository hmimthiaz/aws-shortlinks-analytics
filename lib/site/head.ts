import { canonicalPath, type SitePageFile } from '../../src/shared/site-pages.js'
import { escapeHtml } from './html.js'
import type { PageContext } from './sections.js'

interface PageMeta {
  title: (site: string) => string
  description: (site: string) => string
}

const INDEX_TITLE_SUFFIX = 'Short links, by invitation'
const DEFAULT_IMAGE_PATH = '/site/assets/brand/social-card.png'

export const PAGE_META: Readonly<Record<SitePageFile, PageMeta>> = {
  'index.html': {
    title: (site) => `${site} · ${INDEX_TITLE_SUFFIX}`,
    description: () =>
      'Invite-only short links with click stats. No IP addresses kept, every link checked for safety. Open source, on AWS.',
  },
  'about.html': {
    title: (site) => `About · ${site}`,
    description: (site) => `Why ${site} exists, who runs it and how it's built.`,
  },
  'contact.html': {
    title: (site) => `Contact · ${site}`,
    description: () => 'Ask a question, report a harmful link or make a request about your data.',
  },
  'terms.html': {
    title: (site) => `Terms · ${site}`,
    description: (site) => `The rules for using ${site}.`,
  },
  'privacy.html': {
    title: (site) => `Privacy · ${site}`,
    description: (site) => `What ${site} keeps, for how long, and why.`,
  },
  'mcp.html': {
    title: (site) => `AI apps · ${site}`,
    description: (site) =>
      `Connect your AI app to your ${site} account to create links and check clicks.`,
  },
  '404.html': {
    title: (site) => `Link not found · ${site}`,
    description: () => "This short link doesn't exist.",
  },
  'link-disabled.html': {
    title: (site) => `Link paused · ${site}`,
    description: () => 'This link is paused.',
  },
  'link-removed.html': {
    title: (site) => `Link removed · ${site}`,
    description: () => 'This link is no longer available.',
  },
}

interface ShareImage {
  url: string
  width: number
  height: number
  alt: string
}

function shareImage(ctx: PageContext): ShareImage {
  const { domain, site } = ctx.values
  const name = site.content.socialImage
  const custom = name === undefined ? undefined : site.images.get(name)
  if (custom) {
    return {
      url: `https://${domain}/site/assets/custom/${custom.name}`,
      width: custom.width,
      height: custom.height,
      alt: domain,
    }
  }
  return {
    url: `https://${domain}${DEFAULT_IMAGE_PATH}`,
    width: 1200,
    height: 630,
    alt: INDEX_TITLE_SUFFIX,
  }
}

function meta(attribute: 'name' | 'property', key: string, value: string | number): string {
  return `<meta ${attribute}="${key}" content="${escapeHtml(String(value))}" />`
}

function shareTags(ctx: PageContext, title: string, description: string, url: string): string[] {
  const { domain, site } = ctx.values
  const image = shareImage(ctx)
  const type = ctx.file === 'about.html' && site.content.operator ? 'profile' : 'website'
  return [
    meta('property', 'og:type', type),
    meta('property', 'og:site_name', domain),
    meta('property', 'og:title', title),
    meta('property', 'og:description', description),
    meta('property', 'og:url', url),
    meta('property', 'og:image', image.url),
    meta('property', 'og:image:width', image.width),
    meta('property', 'og:image:height', image.height),
    meta('property', 'og:image:alt', image.alt),
    meta('property', 'og:locale', 'en_US'),
    meta('name', 'twitter:card', 'summary_large_image'),
    meta('name', 'twitter:title', title),
    meta('name', 'twitter:description', description),
    meta('name', 'twitter:image', image.url),
    meta('name', 'twitter:image:alt', image.alt),
  ]
}

export function renderHead(ctx: PageContext): string {
  if (!Object.hasOwn(PAGE_META, ctx.file)) throw new Error(`No head metadata for ${ctx.file}`)
  const page = PAGE_META[ctx.file as SitePageFile]
  const { domain, googleAnalyticsId } = ctx.values
  const title = page.title(domain)
  const description = page.description(domain)
  const canonical = `https://${domain}${canonicalPath(ctx.file) ?? ''}`
  const lines = [
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${escapeHtml(title)}</title>`,
    meta('name', 'description', description),
  ]
  if (ctx.indexed) lines.push(`<link rel="canonical" href="${escapeHtml(canonical)}" />`)
  else lines.push('<meta name="robots" content="noindex" />')
  lines.push(
    '<meta name="theme-color" content="#ffffff" />',
    '<link rel="icon" href="/favicon.ico" sizes="32x32" />',
    '<link rel="icon" href="/site/assets/brand/favicon.svg" type="image/svg+xml" />',
    '<link rel="apple-touch-icon" href="/site/assets/brand/apple-touch-icon.png" />',
    '<link rel="manifest" href="/site/assets/brand/site.webmanifest" />',
    '<link rel="preload" href="/site/assets/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin />',
    '<link rel="stylesheet" href="/site/assets/site.css" />',
    '<script src="/site/assets/menu.js" defer></script>',
  )
  if (ctx.indexed) lines.push(...shareTags(ctx, title, description, canonical))
  if (ctx.indexed && googleAnalyticsId) {
    lines.push(
      `<script src="/site/assets/consent.js" data-ga-id="${escapeHtml(googleAnalyticsId)}" defer></script>`,
    )
  }
  return lines.join('\n    ')
}
