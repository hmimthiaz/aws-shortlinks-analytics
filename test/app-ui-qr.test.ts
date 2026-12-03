import { describe, expect, it } from 'vitest'
import { QR_QUIET, qrMatrix, qrPngScale, qrSvgText } from '../app/src/ui/qr.js'

const LINK = 'https://dxb.io/abc'

describe('qrMatrix', () => {
  it('is square with 25 modules', () => {
    const m = qrMatrix(LINK)
    expect(m.length).toBe(25)
    for (const row of m) expect(row.length).toBe(m.length)
  })

  it('has a dark finder pattern border top-left', () => {
    const m = qrMatrix(LINK)
    for (let i = 0; i < 7; i++) {
      expect(m[0]![i]).toBe(true)
      expect(m[6]![i]).toBe(true)
      expect(m[i]![0]).toBe(true)
      expect(m[i]![6]).toBe(true)
    }
  })

  it('is deterministic', () => {
    expect(qrMatrix(LINK)).toEqual(qrMatrix(LINK))
  })
})

describe('qrPngScale', () => {
  it('targets about 1,000 px', () => {
    expect(qrPngScale(25)).toBe(31)
    expect(qrPngScale(33)).toBe(25)
  })
})

describe('qrSvgText', () => {
  it('includes the viewBox, colours and one segment per dark module', () => {
    const m = qrMatrix(LINK)
    const n = m.length
    const text = qrSvgText(m, 1024)
    expect(text).toContain(`viewBox="0 0 ${n + QR_QUIET * 2} ${n + QR_QUIET * 2}"`)
    expect(text).toContain('fill="#fff"')
    expect(text).toContain('fill="#000"')
    const dark = m.flat().filter(Boolean).length
    expect(text.match(/M\d+ \d+h1v1h-1z/g)?.length).toBe(dark)
  })
})
