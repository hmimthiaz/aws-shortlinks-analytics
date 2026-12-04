import type { Block } from '../../config/site-schema.js'
import type { SiteImage } from '../../config/site-load.js'
import { escapeHtml, stripTags, unescapeHtml } from './html.js'
import { formatInline } from './inline.js'

export interface BlockContext {
  images: ReadonlyMap<string, SiteImage>
  headingIds?: boolean
}

type TimelineItem = Extract<Block, { type: 'timeline' }>['items'][number]

const GLOW =
  '<div class="sunset absolute -right-10 -top-10 size-32 rounded-full opacity-40 blur-2xl" aria-hidden="true"></div>'

function timelineColumns(count: number): string {
  if (count === 1) return 'sm:grid-cols-1'
  if (count === 2 || count === 4) return 'sm:grid-cols-2'
  return 'sm:grid-cols-3'
}

function timelineItem(item: TimelineItem): string {
  if (item.highlight) {
    const text = item.text
      ? `<p class="relative mt-1 text-sm text-neutral-content/75">${formatInline(item.text)}</p>`
      : ''
    return `<li class="relative overflow-hidden rounded-2xl bg-neutral p-5 text-neutral-content">${GLOW}<div class="relative font-mono text-sm text-neutral-content/60">${escapeHtml(item.date)}</div><div class="relative mt-1 font-semibold">${formatInline(item.title)}</div>${text}</li>`
  }
  const text = item.text
    ? `<p class="mt-1 text-sm text-base-content/70">${formatInline(item.text)}</p>`
    : ''
  return `<li class="card-soft p-5"><div class="font-mono text-sm text-base-content/50">${escapeHtml(item.date)}</div><div class="mt-1 font-semibold">${formatInline(item.title)}</div>${text}</li>`
}

function imageBlock(block: Extract<Block, { type: 'image' }>, ctx: BlockContext): string {
  const image = ctx.images.get(block.src)
  if (!image) throw new Error(`Missing site image: ${block.src}`)
  const alt = block.decorative ? '' : block.alt
  const caption = block.caption
    ? `<figcaption class="mt-2 text-sm text-base-content/60">${formatInline(block.caption)}</figcaption>`
    : ''
  const open = block.width === 'full' ? '<figure>' : '<figure class="max-w-3xl">'
  return `${open}<img src="/site/assets/custom/${escapeHtml(block.src)}" alt="${escapeHtml(alt)}" width="${image.width}" height="${image.height}" loading="lazy" decoding="async" class="w-full h-auto rounded-2xl border border-base-300">${caption}</figure>`
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'section'
  )
}

function renderBlock(block: Block, ctx: BlockContext, id: string | undefined): string {
  switch (block.type) {
    case 'paragraph':
      return `<p class="max-w-3xl text-lg leading-relaxed text-base-content/75">${formatInline(block.text)}</p>`
    case 'heading':
      return `<h2${id ? ` data-heading-id="${id}"` : ''} class="max-w-3xl pt-4 text-2xl font-bold tracking-tight">${formatInline(block.text)}</h2>`
    case 'image':
      return imageBlock(block, ctx)
    case 'quote': {
      const cite = block.cite
        ? `<cite class="mt-2 block text-sm not-italic text-base-content/60">— ${escapeHtml(block.cite)}</cite>`
        : ''
      return `<blockquote class="max-w-3xl border-l-2 border-base-content pl-5 text-lg italic">${formatInline(block.text)}${cite}</blockquote>`
    }
    case 'list':
      return `<ul class="max-w-3xl list-disc space-y-1 pl-6 text-base-content/75">${block.items.map((item) => `<li>${formatInline(item)}</li>`).join('')}</ul>`
    case 'timeline':
      return `<ol class="relative grid max-w-3xl gap-6 border-base-300 sm:gap-4 ${timelineColumns(block.items.length)}">${block.items.map(timelineItem).join('')}</ol>`
    case 'callout':
      return `<div class="relative max-w-3xl overflow-hidden rounded-2xl bg-neutral p-5 text-neutral-content">${GLOW}<div class="relative font-semibold">${formatInline(block.title)}</div><p class="relative mt-1 text-sm text-neutral-content/75">${formatInline(block.text)}</p></div>`
    case 'button':
      return `<p class="max-w-3xl"><a class="btn btn-primary" href="${escapeHtml(block.href)}">${escapeHtml(block.label)}</a></p>`
  }
}

export function renderBlocks(blocks: readonly Block[], ctx: BlockContext): string {
  const headingId = (block: Block): string | undefined =>
    ctx.headingIds && block.type === 'heading'
      ? slug(unescapeHtml(stripTags(formatInline(block.text))))
      : undefined
  return `<div class="space-y-5">${blocks.map((block) => renderBlock(block, ctx, headingId(block))).join('')}</div>`
}

const PAGE_ID = /\sid="([^"]+)"/g
const PENDING_ID = /<h2 data-heading-id="([^"]+)"/g

// Extra headings wait for the whole page so their ids can avoid every id already on it.
export function placeHeadingIds(html: string): string {
  const used = new Set([...html.matchAll(PAGE_ID)].map(([, id = '']) => id))
  return html.replace(PENDING_ID, (_match, base: string) => {
    let id = base
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`
    used.add(id)
    return `<h2 id="${id}"`
  })
}
