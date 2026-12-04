const TOC_TOKEN = '{{TOC}}'
const HEADING = /<h2 id="([^"]+)"[^>]*>([\s\S]*?)<\/h2>/g

export function fillToc(html: string, file: string): string {
  if (!html.includes(TOC_TOKEN)) return html
  const ids = new Set<string>()
  const items = [...html.matchAll(HEADING)].map(([, id = '', title = '']) => {
    if (ids.has(id)) throw new Error(`Duplicate heading id ${id} in ${file}`)
    ids.add(id)
    return `<li><a href="#${id}">${title}</a></li>`
  })
  return html.replaceAll(TOC_TOKEN, () => items.join(''))
}
