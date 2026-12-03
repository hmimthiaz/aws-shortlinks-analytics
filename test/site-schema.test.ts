import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { isAllowedHref, siteContentSchema } from '../config/site-schema.js'

const fixture: unknown = JSON.parse(
  readFileSync(new URL('./fixtures/site.json', import.meta.url), 'utf8'),
)

const failure = (input: unknown) => {
  const result = siteContentSchema.safeParse(input)
  if (result.success) throw new Error('expected parse to fail')
  return result.error.issues
}

const paths = (input: unknown) => failure(input).map((issue) => issue.path.join('.'))
const about = (...blocks: unknown[]) => ({ about: { blocks } })
const paragraph = (text: string) => ({ type: 'paragraph', text })
const image = (fields: Record<string, unknown>) => ({
  type: 'image',
  src: 'me.png',
  alt: 'x',
  ...fields,
})

describe('site content schema', () => {
  it('accepts an empty file and the fixture', () => {
    expect(siteContentSchema.parse({})).toEqual({})
    expect(() => siteContentSchema.parse(fixture)).not.toThrow()
  })

  it('names the field of an unknown block type', () => {
    expect(paths(about({ type: 'video' }))).toContain('about.blocks.0.type')
  })

  it('refuses an unknown top-level key', () => {
    expect(failure({ sponsors: [] })[0]?.code).toBe('unrecognized_keys')
  })

  it('refuses 41 blocks', () => {
    expect(paths(about(...Array.from({ length: 41 }, () => paragraph('x'))))).toContain(
      'about.blocks',
    )
  })

  it('refuses .svg and upper-case image extensions', () => {
    expect(paths(about(image({ src: 'me.svg' })))).toContain('about.blocks.0.src')
    expect(paths(about(image({ src: 'Me.PNG' })))).toContain('about.blocks.0.src')
  })

  it('requires alt unless decorative', () => {
    expect(paths(about(image({ alt: '' })))).toContain('about.blocks.0.alt')
    expect(siteContentSchema.safeParse(about(image({ alt: '', decorative: true }))).success).toBe(
      true,
    )
  })

  it('refuses unsafe inline links in a paragraph', () => {
    expect(paths(about(paragraph('[x](http://a.b)')))).toContain('about.blocks.0.text')
    expect(paths(about(paragraph('[x](javascript:alert(1))')))).toContain('about.blocks.0.text')
  })

  it('refuses a non-https sourceUrl', () => {
    expect(paths({ sourceUrl: 'http://example.com' })).toEqual(['sourceUrl'])
  })

  it('enforces length caps', () => {
    expect(paths(about({ type: 'heading', text: 'h'.repeat(121) }))).toContain(
      'about.blocks.0.text',
    )
    expect(paths(about(paragraph('p'.repeat(2001))))).toContain('about.blocks.0.text')
  })

  it('refuses 7 extraFaq entries, 9 timeline items and an unknown network', () => {
    const faq = Array.from({ length: 7 }, () => ({ q: 'q', a: 'a' }))
    expect(paths({ home: { extraFaq: faq } })).toContain('home.extraFaq')
    const items = Array.from({ length: 9 }, () => ({ date: '2020', title: 't' }))
    expect(paths(about({ type: 'timeline', items }))).toContain('about.blocks.0.items')
    expect(
      paths({ operator: { socials: [{ network: 'tiktok', url: 'https://example.com' }] } }),
    ).toContain('operator.socials.0.network')
  })

  it('refuses a button with an unsafe href', () => {
    expect(paths(about({ type: 'button', label: 'Go', href: '//evil.com' }))).toContain(
      'about.blocks.0.href',
    )
  })
})

describe('isAllowedHref', () => {
  it.each(['https://a.b/c', '/about', '/#features', '/terms#independence', 'mailto:a@b.co'])(
    'allows %s',
    (href) => expect(isAllowedHref(href)).toBe(true),
  )

  it.each([
    '//evil.com',
    '/\\evil.com',
    '/a\\b',
    'http://a.b',
    'javascript:x',
    'about',
    'mailto:nope',
  ])('refuses %s', (href) => expect(isAllowedHref(href)).toBe(false))
})
