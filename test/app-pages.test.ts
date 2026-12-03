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
})
