import { stripTags } from './html.js'

export const TOC_SLOT = '<!--toc-->'
const SLOT = new RegExp(`([ \\t]*)${TOC_SLOT}`, 'g')
const HEADING = /<h2\b[^>]*?\sid="([^"]+)"[^>]*>([\s\S]*?)<\/h2>/g

export function fillToc(html: string, file: string): string {
  if (!html.includes(TOC_SLOT)) return html
  const ids = new Set<string>()
  const items = [...html.matchAll(HEADING)].map(([, id = '', title = '']) => {
    if (ids.has(id)) throw new Error(`Duplicate heading id ${id} in ${file}`)
    ids.add(id)
    return `<li><a href="#${id}">${stripTags(title)}</a></li>`
  })
  return html.replace(SLOT, (_match, indent: string) => indent + items.join(`\n${indent}`))
}
