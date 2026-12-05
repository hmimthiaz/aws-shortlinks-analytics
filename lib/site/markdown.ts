import type { SitePageFile } from '../../src/shared/site-pages.js'
import type { SiteValues } from '../site-bucket.js'
import { PAGE_META } from './head.js'

interface Element {
  name: string
  attrs: Readonly<Record<string, string>>
  children: Node[]
}

type Node = Element | string

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'wbr'])
const DROPPED = new Set(['script', 'style', 'svg', 'form', 'button', 'template', 'noscript', 'nav'])
const BLOCK = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'details',
  'div',
  'dl',
  'dd',
  'dt',
  'fieldset',
  'figure',
  'figcaption',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'ul',
])
const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  nbsp: ' ',
  middot: '·',
  rarr: '→',
  mdash: '—',
  ndash: '–',
}
const TOKEN =
  /<!--[\s\S]*?-->|<!\w[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)([^>]*?)(\/?)>|[^<]+|</g
const ATTRIBUTE = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
const BREAK = '\u0000'

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref.startsWith('#x') || ref.startsWith('#X')) {
      return String.fromCodePoint(Number.parseInt(ref.slice(2), 16))
    }
    if (ref.startsWith('#')) return String.fromCodePoint(Number(ref.slice(1)))
    return ENTITIES[ref] ?? whole
  })
}

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const [, name = '', dq, sq, bare] of source.matchAll(ATTRIBUTE)) {
    attrs[name.toLowerCase()] = decode(dq ?? sq ?? bare ?? '')
  }
  return attrs
}

function parse(html: string): Element {
  const root: Element = { name: '#root', attrs: {}, children: [] }
  const stack: Element[] = [root]
  const top = (): Element => stack.at(-1) ?? root
  for (const [token, closing, opening, attrs = '', selfClosing] of html.matchAll(TOKEN)) {
    if (closing !== undefined) {
      const name = closing.toLowerCase()
      const index = stack.map((element) => element.name).lastIndexOf(name)
      if (index > 0) stack.length = index
    } else if (opening !== undefined) {
      const element: Element = {
        name: opening.toLowerCase(),
        attrs: parseAttributes(attrs),
        children: [],
      }
      top().children.push(element)
      if (!selfClosing && !VOID.has(element.name)) stack.push(element)
    } else if (!token.startsWith('<!')) {
      top().children.push(token)
    }
  }
  return root
}

function find(node: Element, name: string): Element | undefined {
  for (const child of node.children) {
    if (typeof child === 'string') continue
    if (child.name === name) return child
    const found = find(child, name)
    if (found) return found
  }
  return undefined
}

function isDropped(node: Node): boolean {
  return (
    typeof node !== 'string' &&
    (DROPPED.has(node.name) ||
      node.attrs['aria-hidden'] === 'true' ||
      node.attrs['data-md'] === 'skip')
  )
}

function isBlock(node: Node): node is Element {
  return typeof node !== 'string' && BLOCK.has(node.name)
}

function rawText(node: Node): string {
  if (typeof node === 'string') return decode(node)
  return node.children.map(rawText).join('')
}

function wrap(marker: string, text: string): string {
  const inner = text.trim()
  if (inner === '') return text
  const lead = /^\s*/.exec(text)?.[0] ?? ''
  const trail = /\s*$/.exec(text)?.[0] ?? ''
  return `${lead}${marker}${inner}${marker}${trail}`
}

class Converter {
  constructor(private readonly origin: string) {}

  private href(href: string): string {
    return href.startsWith('/') && !href.startsWith('//') ? `${this.origin}${href}` : href
  }

  private inline(node: Node): string {
    if (typeof node === 'string') return decode(node).replaceAll('<', '&lt;')
    if (isDropped(node)) return ''
    const text = (): string => node.children.map((child) => this.inline(child)).join('')
    switch (node.name) {
      case 'br':
        return BREAK
      case 'code':
        return wrap('`', rawText(node))
      case 'strong':
      case 'b':
        return wrap('**', text())
      case 'em':
      case 'i':
        return wrap('_', text())
      case 'a': {
        const label = text().trim()
        const href = node.attrs.href
        if (href === undefined || label === '') return text()
        return `[${label}](${this.href(href)})`
      }
      default:
        return text()
    }
  }

  private paragraph(text: string): string {
    return text
      .replace(/\s+/g, ' ')
      .replace(new RegExp(` ?${BREAK} ?`, 'g'), '\n')
      .trim()
  }

  private flow(nodes: readonly Node[]): string[] {
    const blocks: string[] = []
    let run = ''
    const flush = () => {
      const text = this.paragraph(run)
      if (text !== '') blocks.push(text)
      run = ''
    }
    for (const node of nodes) {
      if (isDropped(node)) continue
      if (isBlock(node)) {
        flush()
        blocks.push(...this.block(node))
      } else {
        run += this.inline(node)
      }
    }
    flush()
    return blocks
  }

  private inlineText(element: Element): string {
    return this.paragraph(element.children.map((child) => this.inline(child)).join(''))
  }

  private list(element: Element): string[] {
    const items = element.children.filter(
      (child): child is Element =>
        typeof child !== 'string' && child.name === 'li' && !isDropped(child),
    )
    const lines = items.map((item, index) => {
      const marker = element.name === 'ol' ? `${index + 1}. ` : '- '
      const pad = ' '.repeat(marker.length)
      const body = this.flow(item.children)
        .join('\n\n')
        .split('\n')
        .map((line, n) => (n === 0 || line === '' ? line : `${pad}${line}`))
        .join('\n')
      return `${marker}${body}`
    })
    return lines.length === 0 ? [] : [lines.join('\n')]
  }

  private table(element: Element): string[] {
    const rows: Element[] = []
    const collect = (node: Element) => {
      for (const child of node.children) {
        if (typeof child === 'string' || isDropped(child)) continue
        if (child.name === 'tr') rows.push(child)
        else collect(child)
      }
    }
    collect(element)
    const cells = rows.map((row) =>
      row.children
        .filter((c): c is Element => typeof c !== 'string' && (c.name === 'th' || c.name === 'td'))
        .map((cell) => this.inlineText(cell).replaceAll('\n', ' ').replaceAll('|', '\\|')),
    )
    const [header, ...body] = cells
    if (header === undefined) return []
    const line = (row: string[]) => `| ${row.join(' | ')} |`
    return [[line(header), line(header.map(() => '---')), ...body.map(line)].join('\n')]
  }

  block(element: Element): string[] {
    const { name } = element
    if (/^h[1-6]$/.test(name)) {
      const text = this.inlineText(element).replaceAll('\n', ' ')
      const level = Math.min(Number(name.slice(1)), 4)
      return text === '' ? [] : [`${'#'.repeat(level)} ${text}`]
    }
    switch (name) {
      case 'ul':
      case 'ol':
        return this.list(element)
      case 'table':
        return this.table(element)
      case 'pre':
        return [`\`\`\`\n${rawText(element).replace(/\n+$/, '')}\n\`\`\``]
      case 'hr':
        return []
      case 'summary': {
        const text = this.inlineText(element).replaceAll('\n', ' ')
        return text === '' ? [] : [`### ${text}`]
      }
      case 'blockquote':
        return this.flow(element.children).map((block) =>
          block.replace(/^/gm, '> ').replace(/^> $/gm, '>'),
        )
      default:
        return this.flow(element.children)
    }
  }
}

function render(html: string, origin: string): string[] {
  const root = parse(html)
  const main = find(root, 'main') ?? root
  return new Converter(origin).block(main)
}

function finish(blocks: readonly string[]): string {
  return `${blocks.join('\n\n')}\n`
}

export function htmlToMarkdown(html: string, origin: string): string {
  return finish(render(html, origin))
}

export function pageMarkdown(html: string, file: SitePageFile, values: SiteValues): string {
  const blocks = render(html, `https://${values.domain}`)
  const index = blocks.findIndex((block) => block.startsWith('# '))
  if (index === 0) return finish(blocks)
  if (index > 0) {
    const rest = blocks.filter((_, i) => i !== index)
    return finish([blocks[index] ?? '', ...rest])
  }
  return finish([`# ${PAGE_META[file].title(values.domain)}`, ...blocks])
}
