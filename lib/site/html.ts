export { escapeHtml } from '../../src/shared/escape-html.js'

const TAG = /<[^>]*>/g

export function stripTags(html: string): string {
  let text = html
  let previous
  do {
    previous = text
    text = text.replace(TAG, '')
  } while (text !== previous)
  return text
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#123;': '{',
}

export function unescapeHtml(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|#39|#123);/g, (entity) => ENTITIES[entity] ?? entity)
}

export function escapeScriptJson(json: string): string {
  return json.replace(
    /[<>&\u2028\u2029]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}
