import { describe, expect, it } from 'vitest'
import type { Block } from '../config/site-schema.js'
import type { SiteImage } from '../config/site-load.js'
import { renderBlocks, type BlockContext } from '../lib/site/blocks.js'

const image: SiteImage = {
  name: 'a.png',
  bytes: Buffer.from(''),
  width: 640,
  height: 480,
  contentType: 'image/png',
}
const ctx: BlockContext = {
  domain: 'example.com',
  appHost: 'app.example.com',
  images: new Map([['a.png', image]]),
}
const render = (...blocks: Block[]) => renderBlocks(blocks, ctx)

describe('renderBlocks', () => {
  it('wraps blocks and renders a paragraph', () => {
    const html = render({ type: 'paragraph', text: 'Hello' })
    expect(html).toMatch(/^<div class="space-y-5">/)
    expect(html).toContain(
      '<p class="max-w-3xl text-lg leading-relaxed text-base-content/75">Hello</p>',
    )
  })

  it('renders a heading', () => {
    expect(render({ type: 'heading', text: 'Title' })).toContain(
      '<h2 class="max-w-3xl pt-4 text-2xl font-bold tracking-tight">Title</h2>',
    )
  })

  it('renders an image with sizes, lazy loading and caption', () => {
    const html = render({ type: 'image', src: 'a.png', alt: 'An A', caption: 'Cap', width: 'text' })
    expect(html).toContain('<figure class="max-w-3xl">')
    expect(html).toContain('src="/site/assets/custom/a.png"')
    expect(html).toContain('alt="An A" width="640" height="480" loading="lazy"')
    expect(html).toContain('<figcaption class="mt-2 text-sm text-base-content/60">Cap</figcaption>')
  })

  it('renders full-width and decorative images', () => {
    const html = render({ type: 'image', src: 'a.png', alt: 'x', decorative: true, width: 'full' })
    expect(html).toContain('<figure>')
    expect(html).toContain('alt=""')
  })

  it('renders a quote with cite', () => {
    const html = render({ type: 'quote', text: 'Q', cite: 'Me' })
    expect(html).toContain(
      '<blockquote class="max-w-3xl border-l-2 border-base-content pl-5 text-lg italic">Q',
    )
    expect(html).toContain('not-italic text-base-content/60">— Me</cite>')
  })

  it('renders a list', () => {
    const html = render({ type: 'list', items: ['one', 'two'] })
    expect(html).toContain('<ul class="max-w-3xl list-disc space-y-1 pl-6 text-base-content/75">')
    expect(html).toContain('<li>one</li><li>two</li>')
  })

  it('renders a timeline with one highlighted item and three columns', () => {
    const html = render({
      type: 'timeline',
      items: [
        { date: '2014', title: 'A' },
        { date: '2020', title: 'B', text: 'bb' },
        { date: '2026', title: 'C', text: 'cc', highlight: true },
      ],
    })
    expect(html).toContain('sm:grid-cols-3')
    expect(html.match(/bg-neutral/g)).toHaveLength(1)
    expect(html).toContain('<li class="card-soft p-5">')
    expect(html).toContain('aria-hidden="true"')
  })

  it('picks timeline columns by count', () => {
    const items = (n: number) => Array.from({ length: n }, () => ({ date: 'd', title: 't' }))
    expect(render({ type: 'timeline', items: items(1) })).toContain('sm:grid-cols-1')
    expect(render({ type: 'timeline', items: items(2) })).toContain('sm:grid-cols-2')
    expect(render({ type: 'timeline', items: items(4) })).toContain('sm:grid-cols-2')
  })

  it('renders a callout', () => {
    const html = render({ type: 'callout', title: 'T', text: 'X' })
    expect(html).toContain('<div class="relative max-w-3xl overflow-hidden rounded-2xl bg-neutral')
    expect(html).toContain('font-semibold">T</div>')
  })

  it('renders a button', () => {
    expect(render({ type: 'button', label: 'Go', href: 'https://e.com/' })).toContain(
      '<p class="max-w-3xl"><a class="btn btn-primary" href="https://e.com/">Go</a></p>',
    )
  })

  it('escapes text, links markdown, and emits no style or braces', () => {
    const html = render({ type: 'paragraph', text: '<script>x</script> [x](https://e.com)' })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('<a class="link"')
    expect(html).not.toContain('style=')
    expect(html).not.toContain('{{')
  })

  it('throws for a missing image', () => {
    expect(() => render({ type: 'image', src: 'nope.png', alt: 'x', width: 'text' })).toThrow(
      'Missing site image',
    )
  })
})
