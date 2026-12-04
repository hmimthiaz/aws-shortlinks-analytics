import { stripTags } from './html.js'

export const TOC_SLOT = '<!--toc-->'
const HEADING = /<h2 id="([^"]+)"[^>]*>([\s\S]*?)<\/h2>/g

export function fillToc(html: string, file: string): string {
  if (!html.includes(TOC_SLOT)) return html
  const ids = new Set<string>()
  const items = [...html.matchAll(HEADING)].map(([, id = '', title = '']) => {
    if (ids.has(id)) throw new Error(`Duplicate heading id ${id} in ${file}`)
    ids.add(id)
    return `<li><a href="#${id}">${stripTags(title)}</a></li>`
  })
  return html.replaceAll(TOC_SLOT, () => items.join(''))
}
