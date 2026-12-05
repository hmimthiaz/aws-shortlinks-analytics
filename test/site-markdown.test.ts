import { describe, expect, it } from 'vitest'
import { htmlToMarkdown } from '../lib/site/markdown.js'

const ORIGIN = 'https://example.com'
const md = (html: string) => htmlToMarkdown(html, ORIGIN)

describe('htmlToMarkdown', () => {
  it('converts headings, entities and root-relative links inside main', () => {
    expect(md('<main><h2>A &amp; B</h2><p>See <a href="/about">About</a>.</p></main>')).toBe(
      '## A & B\n\nSee [About](https://example.com/about).\n',
    )
  })

  it('ignores everything outside main', () => {
    expect(md('<header><p>Menu</p></header><main><p>Body</p></main><footer>Foot</footer>')).toBe(
      'Body\n',
    )
  })

  it('drops an aria-hidden subtree and keeps the text after it', () => {
    expect(
      md(
        '<main><div aria-hidden="true"><div><div>Art</div>card</div>more</div><p>After</p></main>',
      ),
    ).toBe('After\n')
  })

  it('drops scripts, styles, svg, forms, buttons and nav', () => {
    expect(
      md(
        '<main><script>x()</script><style>p{}</style><svg><path d="M0"/></svg><form><input /><label>L</label></form><button>B</button><nav><a href="/">Home</a></nav><p>Kept</p></main>',
      ),
    ).toBe('Kept\n')
  })

  it('converts lists, indenting continuation blocks to the item content', () => {
    expect(md('<ul><li>One</li><li>Two</li></ul>')).toBe('- One\n- Two\n')
    expect(md('<ol><li>A<ul><li>B</li></ul></li><li>C</li></ol>')).toBe('1. A\n\n   - B\n2. C\n')
    expect(md('<ol><li><h3>A</h3><p>B</p></li></ol>')).toBe('1. ### A\n\n   B\n')
  })

  it('drops a subtree marked data-md="skip"', () => {
    expect(
      md('<main><details data-md="skip"><summary>Menu</summary></details><p>Kept</p></main>'),
    ).toBe('Kept\n')
  })

  it('converts a table to GFM', () => {
    expect(
      md(
        '<table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table>',
      ),
    ).toBe('| H1 | H2 |\n| --- | --- |\n| a | b |\n')
  })

  it('converts inline formatting, code, pre, br, details and blockquote', () => {
    expect(
      md(
        '<main><p><strong>Bold</strong> <em>it</em> <code>a &lt;b&gt;</code><br>next <a href="#top">Top</a></p><pre><code>line 1\nline 2\n</code></pre><details><summary>Q?</summary><p>Answer</p></details><blockquote><p>Said</p></blockquote></main>',
      ),
    ).toBe(
      '**Bold** _it_ `a <b>`\nnext [Top](#top)\n\n```\nline 1\nline 2\n```\n\n### Q?\n\nAnswer\n\n> Said\n',
    )
  })

  it('decodes named and numeric entities and collapses whitespace', () => {
    expect(md('<p>  a&nbsp;&middot;&rarr;&mdash;&ndash;&#39;&#x41;&quot;\n\n  b  </p>')).toBe(
      'a ·→—–\'A" b\n',
    )
  })

  it('escapes a literal angle bracket in text', () => {
    expect(md('<p>&lt;div&gt;</p>')).toBe('&lt;div>\n')
  })
})
