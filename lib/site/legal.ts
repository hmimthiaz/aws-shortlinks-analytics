import { renderBlocks } from './blocks.js'
import { escapeHtml } from './html.js'
import { formatInline } from './inline.js'
import type { PageContext } from './sections.js'

export function renderContactRef(ctx: PageContext): string {
  if (ctx.values.contactForm) return '<a class="link" href="/contact">the contact form</a>'
  return '<a class="link" href="mailto:{{CONTACT_EMAIL}}">{{CONTACT_EMAIL}}</a>'
}

export function renderOperatorName(ctx: PageContext): string {
  const url = ctx.values.site.content.operator?.url
  if (!url) return '{{OPERATOR_NAME}}'
  return `<a class="link" href="${escapeHtml(url)}">{{OPERATOR_NAME}}</a>`
}

export function renderTermsIndependenceExtra(ctx: PageContext): string {
  const extra = ctx.values.site.content.legal?.terms?.independenceExtra
  return extra ? `<p>${formatInline(extra, ctx.link)}</p>` : ''
}

export function renderTermsExtra(ctx: PageContext): string {
  const blocks = ctx.values.site.content.legal?.terms?.extraBlocks
  if (!blocks) return ''
  return renderBlocks(blocks, { ...ctx.link, images: ctx.values.site.images })
}
