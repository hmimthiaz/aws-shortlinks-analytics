import { describe, expect, it } from 'vitest'
import { imageSize } from '../lib/site/image-size.js'

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))
const be32 = (value: number) => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
]
const be16 = (value: number) => [(value >>> 8) & 255, value & 255]
const le16 = (value: number) => [value & 255, (value >>> 8) & 255]
const le24 = (value: number) => [value & 255, (value >>> 8) & 255, (value >>> 16) & 255]
const bytes = (...parts: number[][]) => new Uint8Array(parts.flat())

function png(width: number, height: number) {
  return bytes(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    be32(13),
    ascii('IHDR'),
    be32(width),
    be32(height),
    [8, 6, 0, 0, 0],
  )
}

function jpeg(sof: number, width: number, height: number, withSof = true) {
  const app0 = [0xff, 0xe0, ...be16(16), ...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]
  const frame = [
    0xff,
    sof,
    ...be16(17),
    8,
    ...be16(height),
    ...be16(width),
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
  ]
  return bytes([0xff, 0xd8], app0, withSof ? frame : [], [0xff, 0xd9])
}

function webpVp8(width: number, height: number) {
  return bytes(
    ascii('RIFF'),
    [0, 0, 0, 0],
    ascii('WEBP'),
    ascii('VP8 '),
    [10, 0, 0, 0],
    [0, 0, 0],
    [0x9d, 0x01, 0x2a],
    le16(width),
    le16(height),
  )
}

function webpVp8l(width: number, height: number) {
  const bits = (width - 1) | ((height - 1) << 14)
  return bytes(
    ascii('RIFF'),
    [0, 0, 0, 0],
    ascii('WEBP'),
    ascii('VP8L'),
    [5, 0, 0, 0],
    [0x2f],
    [bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, (bits >>> 24) & 255],
  )
}

function webpVp8x(width: number, height: number) {
  return bytes(
    ascii('RIFF'),
    [0, 0, 0, 0],
    ascii('WEBP'),
    ascii('VP8X'),
    [10, 0, 0, 0],
    [0, 0, 0, 0],
    le24(width - 1),
    le24(height - 1),
  )
}

const box = (type: string, ...body: number[][]) => {
  const content = body.flat()
  return [...be32(8 + content.length), ...ascii(type), ...content]
}

function avif(width: number, height: number, withIspe = true) {
  const ispe = withIspe ? box('ispe', [0, 0, 0, 0], be32(width), be32(height)) : box('free', [0, 0])
  const ipco = box('ipco', box('pixi', [0, 0, 0, 0, 1, 8]), ispe)
  const meta = box('meta', [0, 0, 0, 0], box('hdlr', [0, 0, 0, 0]), box('iprp', ipco))
  const ftyp = box('ftyp', ascii('avif'), be32(0), ascii('mif1'), ascii('avif'))
  return bytes(ftyp, meta)
}

describe('imageSize', () => {
  it('reads PNG', () => {
    expect(imageSize(png(640, 480), 'png')).toEqual({ width: 640, height: 480 })
  })

  it('reads JPEG with an APP0 segment before SOF0', () => {
    expect(imageSize(jpeg(0xc0, 1200, 630), 'jpeg')).toEqual({ width: 1200, height: 630 })
  })

  it('reads progressive JPEG (SOF2)', () => {
    expect(imageSize(jpeg(0xc2, 1200, 630), 'jpeg')).toEqual({ width: 1200, height: 630 })
  })

  it('reads WebP VP8', () => {
    expect(imageSize(webpVp8(320, 200), 'webp')).toEqual({ width: 320, height: 200 })
  })

  it('reads WebP VP8L', () => {
    expect(imageSize(webpVp8l(321, 201), 'webp')).toEqual({ width: 321, height: 201 })
  })

  it('reads WebP VP8X', () => {
    expect(imageSize(webpVp8x(1920, 1080), 'webp')).toEqual({ width: 1920, height: 1080 })
  })

  it('reads AVIF from nested meta/iprp/ipco/ispe', () => {
    expect(imageSize(avif(800, 600), 'avif')).toEqual({ width: 800, height: 600 })
  })

  it.each([
    ['PNG bytes passed as jpeg', () => imageSize(png(640, 480), 'jpeg')],
    ['truncated IHDR', () => imageSize(png(640, 480).slice(0, 22), 'png')],
    ['JPEG with no SOF before EOI', () => imageSize(jpeg(0xc0, 10, 10, false), 'jpeg')],
    ['AVIF without ispe', () => imageSize(avif(800, 600, false), 'avif')],
    ['width 0', () => imageSize(png(0, 480), 'png')],
    ['width 20001', () => imageSize(png(20001, 480), 'png')],
  ])('throws for %s', (_name, run) => {
    expect(run).toThrow('Unreadable image header')
  })
})
