import { describe, expect, it } from 'vitest'
import { escapeHtml } from '../lib/site/html.js'
import { decorateExternalLinks, formatInline, isExternalHref } from '../lib/site/inline.js'

const ctx = { domain: 'example.com', appHost: 'app.example.com' }

const ARROW =
  '<svg class="ext-arrow" viewBox="6 6 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9" /></svg>'
const NOTE = '<span class="sr-only"> (opens in a new tab)</span>'

describe('escapeHtml', () => {
  it('replaces the five HTML characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    )
  })
})

describe('isExternalHref', () => {
  it('treats only https URLs on other hosts as external', () => {
    expect(isExternalHref('https://e.com/x', ctx)).toBe(true)
    expect(isExternalHref('https://example.com/x', ctx)).toBe(false)
    expect(isExternalHref('https://www.example.com/', ctx)).toBe(false)
    expect(isExternalHref('https://app.example.com/', ctx)).toBe(false)
    expect(isExternalHref('/about', ctx)).toBe(false)
    expect(isExternalHref('mailto:a@b.co', ctx)).toBe(false)
  })
})

describe('formatInline', () => {
  it('escapes before turning markup into tags', () => {
    expect(formatInline('a <b> & **c**', ctx)).toBe('a &lt;b&gt; &amp; <strong>c</strong>')
  })

  it('escapes script tags, quotes and apostrophes', () => {
    expect(formatInline(`<script>"x"</script> it's`, ctx)).toBe(
      '&lt;script&gt;&quot;x&quot;&lt;/script&gt; it&#39;s',
    )
  })

  it('cannot form a placeholder', () => {
    expect(formatInline('{{SITE_NAME}}', ctx)).toBe('&#123;&#123;SITE_NAME}}')
  })

  it('keeps an ampersand in an href escaped', () => {
    expect(formatInline('[x](https://e.com/?a=1&b=2)', ctx)).toContain(
      'href="https://e.com/?a=1&amp;b=2"',
    )
  })

  it.each(['[x](javascript:alert(1))', '[x](http://e.com)', '[x](/\\evil.com)'])(
    'refuses %s',
    (text) => {
      expect(() => formatInline(text, ctx)).toThrow('Link not allowed in site content')
    },
  )

  it('renders root paths and mail links untouched', () => {
    expect(formatInline('[x](/about)', ctx)).toBe('<a class="link" href="/about">x</a>')
    expect(formatInline('[x](mailto:a@b.co)', ctx)).toBe(
      '<a class="link" href="mailto:a@b.co">x</a>',
    )
  })

  it('turns emphasis and line breaks into tags', () => {
    expect(formatInline('*a* and **b**', ctx)).toBe('<em>a</em> and <strong>b</strong>')
    expect(formatInline('a * b', ctx)).toBe('a * b')
    expect(formatInline('a\nb', ctx)).toBe('a<br />b')
  })

  it('does not apply emphasis inside an href', () => {
    expect(formatInline('[x](/a*b*c)', ctx)).toBe('<a class="link" href="/a*b*c">x</a>')
  })
})

describe('decorateExternalLinks', () => {
  it('marks an external text link with a new tab, rel and a tight arrow', () => {
    expect(decorateExternalLinks('<a class="link" href="https://e.com">read more</a>', ctx)).toBe(
      '<a class="link" href="https://e.com" rel="noopener noreferrer" target="_blank">read ' +
        `<span class="whitespace-nowrap">more${ARROW}</span>${NOTE}</a>`,
    )
  })

  it('gives buttons target and rel only', () => {
    expect(
      decorateExternalLinks('<a class="btn btn-primary" href="https://e.com">Go</a>', ctx),
    ).toBe(
      '<a class="btn btn-primary" href="https://e.com" rel="noopener noreferrer" target="_blank">Go</a>',
    )
  })

  it('gives icon links target and rel only', () => {
    const html = '<a href="https://e.com"><svg></svg></a>'
    expect(decorateExternalLinks(html, ctx)).toBe(
      '<a href="https://e.com" rel="noopener noreferrer" target="_blank"><svg></svg></a>',
    )
  })

  it('merges into an existing rel', () => {
    expect(
      decorateExternalLinks('<a rel="me" href="https://e.com"><svg></svg></a>', ctx),
    ).toContain('rel="me noopener noreferrer"')
  })

  it('leaves internal links untouched', () => {
    const html =
      '<a href="https://example.com/x">x</a><a href="https://app.example.com/">app</a><a href="/about">a</a>'
    expect(decorateExternalLinks(html, ctx)).toBe(html)
  })

  it('decorates a link whose address contains target=', () => {
    const out = decorateExternalLinks('<a href="https://other.org/?target=1">x</a>', ctx)
    expect(out).toContain('target="_blank"')
    expect(out).toContain('rel="noopener noreferrer"')
    expect(out).toContain(NOTE)
  })

  it('leaves a link with its own target attribute alone', () => {
    const html = '<a href="https://other.org/" target="_self">x</a>'
    expect(decorateExternalLinks(html, ctx)).toBe(html)
  })

  it('changes nothing on a second run', () => {
    const once = decorateExternalLinks('<a href="https://e.com">read more</a>', ctx)
    expect(decorateExternalLinks(once, ctx)).toBe(once)
  })

  it('keeps punctuation tight after the link', () => {
    expect(decorateExternalLinks('<a href="https://e.com">read more</a>.', ctx)).toMatch(
      /<\/span><\/a>\.$/,
    )
  })

  it('puts the arrow inside trailing inline tags', () => {
    expect(
      decorateExternalLinks('<a href="https://e.com"><strong>bold</strong></a>', ctx),
    ).toContain(`<strong><span class="whitespace-nowrap">bold${ARROW}</span></strong>${NOTE}`)
  })

  it('emits no style attributes or event handlers', () => {
    const html = formatInline('see [the docs](https://e.com/docs), **now**', ctx)
    expect(html).not.toMatch(/style=|\son\w+=/)
  })
})
