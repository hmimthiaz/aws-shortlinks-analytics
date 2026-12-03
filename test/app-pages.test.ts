import { describe, expect, it } from 'vitest'
import { buildAppPages } from '../lib/app-pages.js'

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https://*.googleusercontent.com; connect-src 'self'; form-action 'self'; base-uri 'none'"

describe('buildAppPages', () => {
  const site = buildAppPages('example.com')

  it('has the three files', () => {
    expect([...site.keys()].sort()).toEqual(['app.css', 'app.js', 'index.html'])
  })

  it('renders a strict index.html', () => {
    const html = site.get('index.html')!
    const match = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(html)
    expect(match?.[1]).toBe(CSP)
    expect(html).toContain('<title>example.com</title>')
    expect(html).not.toContain('{{')
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)/)
  })

  it('bundles a script without innerHTML', () => {
    const js = site.get('app.js')!
    expect(js.length).toBeGreaterThan(0)
    expect(js).not.toContain('innerHTML')
  })

  describe('app.css', () => {
    const css = site.get('app.css')!

    it('is compiled by Tailwind', () => {
      expect(css.startsWith('/*! tailwindcss')).toBe(true)
      expect(css).not.toContain('@import "tailwindcss"')
      expect(css).not.toMatch(/@(import|plugin|source)\b/)
    })

    it('carries the nord and halloween contrast overrides', () => {
      expect(css).toMatch(/254\.027/)
      expect(css).toMatch(/262\.88/)
      expect(css).toContain('halloween')
    })

    it('follows a dark OS theme', () => {
      expect(css).toMatch(/prefers-color-scheme\s*:\s*dark/)
    })

    it('drops the old avatar rules', () => {
      expect(css).not.toContain('.avatar-md')
    })

    it('has no data: URL the CSP would block', () => {
      expect(css).not.toMatch(/url\(\s*["']?data:/)
    })
  })
})
