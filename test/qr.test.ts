import { describe, expect, it } from 'vitest'
import { qrDarkPath, qrMatrix, qrSvgText, qrUrl } from '../src/shared/qr.js'

const LINK = 'https://example.com/abc'

describe('shared qr', () => {
  it('builds the short URL with an encoded code', () => {
    expect(qrUrl('example.com', 'a b')).toBe('https://example.com/a%20b')
  })

  it('makes a 25 module matrix', () => {
    expect(qrMatrix(LINK).length).toBe(25)
  })

  it('writes the SVG text', () => {
    const svg = qrSvgText(qrMatrix(LINK), 1024)
    expect(
      svg.startsWith(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 33 33" width="1024" height="1024" shape-rendering="crispEdges">',
      ),
    ).toBe(true)
    expect(svg).toContain('<rect width="33" height="33" fill="#fff"/>')
  })

  it('draws one dark module', () => {
    expect(qrDarkPath([[true]])).toBe('M4 4h1v1h-1z')
  })
})
