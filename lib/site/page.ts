import type { HtmlValues } from '../site-bucket.js'
import { placeHeadingIds } from './blocks.js'
import { lucideIcon } from './icons.js'
import { decorateExternalLinks } from './inline.js'
import { jsonLd } from './jsonld.js'
import { SECTIONS, type PageContext } from './sections.js'
import { fillToc, TOC_SLOT } from './toc.js'

const TOKEN = /\{\{([^{}]*)\}\}|\{\{/g
const VALUE_TOKEN = /\{\{([A-Z_]+)\}\}/g
const SECTION = /^SECTION:(.+)$/
const ICON = /^ICON:([a-z0-9-]+)(?:\|(.+))?$/

function isValueToken(html: HtmlValues, token: string): token is keyof HtmlValues {
  return Object.hasOwn(html, token)
}

export function fillValues(text: string, html: HtmlValues): string {
  return text.replace(VALUE_TOKEN, (match, token: string) =>
    isValueToken(html, token) ? html[token] : match,
  )
}

function renderSection(name: string, ctx: PageContext): string {
  const section = Object.hasOwn(SECTIONS, name) ? SECTIONS[name] : undefined
  if (!section) throw new Error(`Unknown section ${name} in ${ctx.file}`)
  return section(ctx)
}

function fillTokens(template: string, ctx: PageContext, analyticsPolicy: string): string {
  return template.replace(TOKEN, (match, token: string | undefined) => {
    if (token === undefined) throw new Error(`Unfilled placeholder ${match} in ${ctx.file}`)
    const section = SECTION.exec(token)
    if (section?.[1]) return renderSection(section[1], ctx)
    const icon = ICON.exec(token)
    if (icon?.[1]) return lucideIcon(icon[1], icon[2])
    if (token === 'ANALYTICS_POLICY') return fillTokens(analyticsPolicy, ctx, '')
    if (token === 'TOC') return TOC_SLOT
    if (isValueToken(ctx.html, token)) return ctx.html[token]
    throw new Error(`Unfilled placeholder ${match} in ${ctx.file}`)
  })
}

function withJsonLd(html: string, ctx: PageContext): string {
  return html.replace('</head>', () => `${jsonLd(ctx)}</head>`)
}

function assertFilled(html: string, file: string): string {
  const leftover = /\{\{[^{}]*\}\}|\{\{/.exec(html)
  if (leftover) throw new Error(`Unfilled placeholder ${leftover[0]} in ${file}`)
  return html
}

export function renderPage(template: string, ctx: PageContext, analyticsPolicy: string): string {
  const body = fillToc(placeHeadingIds(fillTokens(template, ctx, analyticsPolicy)), ctx.file)
  const html = assertFilled(decorateExternalLinks(body, ctx.link), ctx.file)
  return ctx.indexed ? withJsonLd(html, ctx) : html
}
