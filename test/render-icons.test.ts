import { icons } from 'lucide'
import { describe, expect, it } from 'vitest'
import { logoSvg, packIco } from '../scripts/render-icons.js'

describe('packIco', () => {
  it('writes the header, entries and PNG bytes for 16/32/48', () => {
    const images = [16, 32, 48].map((size) => ({ size, png: Buffer.alloc(size, size) }))
    const ico = packIco(images)
    expect([...ico.subarray(0, 6)]).toEqual([0, 0, 1, 0, 3, 0])
    let offset = 6 + 16 * 3
    images.forEach(({ size, png }, i) => {
      const entry = ico.subarray(6 + i * 16, 22 + i * 16)
      expect(entry[0]).toBe(size)
      expect(entry[1]).toBe(size)
      expect(entry.readUInt16LE(4)).toBe(1)
      expect(entry.readUInt16LE(6)).toBe(32)
      expect(entry.readUInt32LE(8)).toBe(png.length)
      expect(entry.readUInt32LE(12)).toBe(offset)
      expect(ico.subarray(offset, offset + png.length).equals(png)).toBe(true)
      offset += png.length
    })
    expect(ico.length).toBe(offset)
  })
})

describe('logoSvg', () => {
  it('draws the link-2 mark on a rounded square without scripts', () => {
    const svg = logoSvg({ size: 32, radius: 8, inset: 8 })
    expect(svg).toContain('<rect')
    expect(svg).toContain('rx="8"')
    expect(svg).not.toContain('<script')
    const paths = (icons.Link2 as unknown as [string, { d?: string }][])
      .map(([, attrs]) => attrs.d)
      .filter((d): d is string => d !== undefined)
    expect(paths.length).toBeGreaterThan(0)
    for (const d of paths) expect(svg).toContain(`d="${d}"`)
  })
})
