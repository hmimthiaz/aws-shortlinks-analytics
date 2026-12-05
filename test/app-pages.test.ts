import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { appBinaryFiles, buildAppPages } from '../lib/app-pages.js'

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https://*.googleusercontent.com; connect-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'"

describe('buildAppPages', () => {
  const site = buildAppPages('example.com')

  it('has the page files and the svg icon', () => {
    expect([...site.keys()].sort()).toEqual([
      'app.css',
      'app.js',
      'favicon.svg',
      'index.html',
      'theme.js',
    ])
  })

  it('sets the saved theme before the first paint, without an inline script', () => {
    const html = site.get('index.html')!
    const tag = '<script src="/theme.js"></script>'
    expect(html).toContain(tag)
    expect(html.indexOf(tag)).toBeLessThan(html.indexOf('<link rel="stylesheet"'))
    const js = site.get('theme.js')!
    expect(js).toContain('dxb-dark')
    expect(js).toContain('data-theme')
    expect(js).not.toMatch(/\bimport\b|\bexport\b|innerHTML/)
  })

  it('renders a strict index.html', () => {
    const html = site.get('index.html')!
    const match = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(html)
    expect(match?.[1]).toBe(CSP)
    expect(html).toContain('<title>example.com</title>')
    expect(html).not.toContain('{{')
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)/)
  })

  it('links the three icons in the head', () => {
    const html = site.get('index.html')!
    expect(html).toContain('<link rel="icon" href="/favicon.ico" sizes="32x32" />')
    expect(html).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml" />')
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />')
  })

  it('serves the site favicon.svg byte for byte', () => {
    const source = readFileSync('site/assets/brand/favicon.svg', 'utf8')
    expect(site.get('favicon.svg')).toBe(source)
  })

  it('provides the binary icons', () => {
    const files = appBinaryFiles()
    expect([...files.keys()].sort()).toEqual([
      'apple-touch-icon.png',
      'favicon.ico',
      'fonts/inter-latin.woff2',
    ])
    for (const body of files.values()) expect(body.length).toBeGreaterThan(0)
  })

  it('ships the Inter font', () => {
    expect(appBinaryFiles().get('fonts/inter-latin.woff2')?.length).toBeGreaterThan(10_000)
  })

  it('allows fonts only from itself', () => {
    expect(site.get('index.html')).toContain("font-src 'self'")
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

    it('defines the dxb themes and no stock ones', () => {
      expect(css).toContain('dxb-light')
      expect(css).toContain('dxb-dark')
      expect(css).not.toMatch(/\bnord\b|\bhalloween\b/)
      expect(css).toMatch(/#0a0a0a/i)
    })

    it('loads Inter from the app itself', () => {
      expect(css).toMatch(/font-family:\s*["']?Inter/)
      expect(css).toContain('/fonts/inter-latin.woff2')
    })

    it('keeps light error text readable on its soft tint', () => {
      expect(css).toMatch(/\[data-theme=dxb-light\]\{[^}]*--color-error:#be123c/)
    })

    it('gives buttons the site pill shape', () => {
      expect(css).toMatch(/\.btn\{[^}]*border-radius:\s*999px/)
    })

    it('carries the shared site classes', () => {
      for (const name of ['.brand-mark', '.bar-humans', '.bar-bots', '.page-title', '.tabs-box'])
        expect(css).toContain(name)
    })

    it('scrolls a tab bar sideways instead of wrapping it', () => {
      expect(css).toMatch(/\.tabs-box\{[^}]*flex-wrap:\s*nowrap/)
      expect(css).toMatch(/\.tabs-box\{[^}]*overflow-x:\s*auto/)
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
