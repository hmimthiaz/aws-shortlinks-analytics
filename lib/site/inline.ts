import { INLINE_LINK, isAllowedHref } from '../../config/site-schema.js'
import { escapeHtml } from './html.js'

export interface LinkContext {
  domain: string
  appHost: string
}

const ARROW =
  '<svg class="ext-arrow" viewBox="6 6 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9" /></svg>'
const NEW_TAB_NOTE = '<span class="sr-only"> (opens in a new tab)</span>'
const EXTERNAL_REL = ['noopener', 'noreferrer']

const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/g
const LAST_WORD = /([^\s<>]+)((?:<\/[a-z]+>)*)\s*$/
const HREF_TOKEN = /\0(\d+)\0/g

export function isExternalHref(href: string, ctx: LinkContext): boolean {
  if (!href.startsWith('https://')) return false
  let host: string
  try {
    host = new URL(href).hostname.toLowerCase()
  } catch {
    return false
  }
  const internal = [ctx.domain, `www.${ctx.domain}`, ctx.appHost].map((name) => name.toLowerCase())
  return !internal.includes(host)
}

export function formatInline(text: string, ctx: LinkContext): string {
  const escaped = escapeHtml(text.replaceAll('\0', '')).replaceAll('{', '&#123;')
  const hrefs: string[] = []
  const linked = escaped.replace(INLINE_LINK, (_match, label: string, escapedHref: string) => {
    if (!isAllowedHref(escapedHref.replaceAll('&amp;', '&'))) {
      throw new Error('Link not allowed in site content')
    }
    hrefs.push(escapedHref)
    return `<a class="link" href="\0${hrefs.length - 1}\0">${label}</a>`
  })
  const formatted = linked
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+?)\*/g, '<em>$1</em>')
    .replaceAll('\n', '<br />')
    .replace(HREF_TOKEN, (_match, index: string) => hrefs[Number(index)] ?? '')
  return decorateExternalLinks(formatted, ctx)
}

function attribute(attrs: string, name: string): string | undefined {
  return new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1]
}

function withExternalRel(attrs: string): string {
  const rel = attribute(attrs, 'rel')
  if (rel === undefined) return `${attrs} rel="${EXTERNAL_REL.join(' ')}"`
  const tokens = rel.split(/\s+/).filter(Boolean)
  const merged = [...tokens, ...EXTERNAL_REL.filter((token) => !tokens.includes(token))]
  return attrs.replace(/\brel="[^"]*"/, `rel="${merged.join(' ')}"`)
}

function withArrow(inner: string): string {
  const match = LAST_WORD.exec(inner)
  if (!match) return `${inner}<span class="whitespace-nowrap">${ARROW}</span>${NEW_TAB_NOTE}`
  const [, word, closers] = match
  const head = inner.slice(0, match.index)
  return `${head}<span class="whitespace-nowrap">${word}${ARROW}</span>${closers}${NEW_TAB_NOTE}`
}

export function decorateExternalLinks(html: string, ctx: LinkContext): string {
  return html.replace(ANCHOR, (anchor, attrs: string, inner: string) => {
    const href = attribute(attrs, 'href')
    if (href === undefined || attribute(attrs, 'target') !== undefined) return anchor
    if (!isExternalHref(href.replaceAll('&amp;', '&'), ctx)) return anchor
    const classes = (attribute(attrs, 'class') ?? '').split(/\s+/)
    const isTextLink = !classes.includes('btn') && !inner.includes('<svg')
    const body = isTextLink ? withArrow(inner) : inner
    return `<a${withExternalRel(attrs)} target="_blank">${body}</a>`
  })
}
