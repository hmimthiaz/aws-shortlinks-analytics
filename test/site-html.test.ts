import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { escapeHtml, escapeScriptJson, unescapeHtml } from '../lib/site/html.js'

describe('escapeHtml and unescapeHtml', () => {
  it.each(['plain', `<a href="x">'&'</a>`, '&amp; is already escaped', '&#123;&#123;X}}', '{{X}}'])(
    'round-trips %s',
    (value) => {
      expect(unescapeHtml(escapeHtml(value))).toBe(value)
    },
  )

  it('decodes the brace that inline text escapes', () => {
    expect(unescapeHtml('&#123;&#123;SITE_NAME}}')).toBe('{{SITE_NAME}}')
  })

  it('decodes each entity once', () => {
    expect(unescapeHtml('&amp;lt; &amp;#123; &lt;')).toBe('&lt; &#123; <')
  })
})

describe('escapeScriptJson', () => {
  it('keeps a script element from closing early', () => {
    expect(escapeScriptJson('{"a":"</script>&\u2028\u2029"}')).toBe(
      '{"a":"\\u003c/script\\u003e\\u0026\\u2028\\u2029"}',
    )
  })
})

describe('one escape module', () => {
  it.each(['icons', 'faq', 'inline', 'jsonld'])(
    '%s.ts keeps no escape or unescape of its own',
    (name) => {
      const source = readFileSync(`lib/site/${name}.ts`, 'utf8')
      expect(source).not.toMatch(/replaceAll\('&(?:amp|lt|gt|quot|#39|#123);'/)
      expect(source).not.toMatch(/replace\(\/&\/g/)
      expect(source).not.toMatch(
        /(?:function|const) (?:escapeAttr|escapeHtml|unescapeHtml|escapeScriptJson)\b/,
      )
    },
  )
})
