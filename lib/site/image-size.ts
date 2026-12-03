export type ImageKind = 'png' | 'jpeg' | 'webp' | 'avif'

const MAX_DIMENSION = 20000
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function unreadable(): never {
  throw new Error('Unreadable image header')
}

function u8(bytes: Uint8Array, at: number): number {
  const value = bytes[at]
  if (value === undefined) return unreadable()
  return value
}

function u16be(bytes: Uint8Array, at: number): number {
  return (u8(bytes, at) << 8) | u8(bytes, at + 1)
}

function u16le(bytes: Uint8Array, at: number): number {
  return u8(bytes, at) | (u8(bytes, at + 1) << 8)
}

function u24le(bytes: Uint8Array, at: number): number {
  return u8(bytes, at) | (u8(bytes, at + 1) << 8) | (u8(bytes, at + 2) << 16)
}

function u32be(bytes: Uint8Array, at: number): number {
  return (
    u8(bytes, at) * 0x1000000 +
    ((u8(bytes, at + 1) << 16) | (u8(bytes, at + 2) << 8) | u8(bytes, at + 3))
  )
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  if (at < 0 || at + length > bytes.length) return unreadable()
  let text = ''
  for (let i = 0; i < length; i += 1) text += String.fromCharCode(u8(bytes, at + i))
  return text
}

function checked(width: number, height: number): { width: number; height: number } {
  if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    return unreadable()
  }
  return { width, height }
}

function pngSize(bytes: Uint8Array) {
  if (!PNG_SIGNATURE.every((value, index) => bytes[index] === value)) return unreadable()
  if (ascii(bytes, 12, 4) !== 'IHDR') return unreadable()
  return checked(u32be(bytes, 16), u32be(bytes, 20))
}

function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
}

function jpegSize(bytes: Uint8Array) {
  if (u8(bytes, 0) !== 0xff || u8(bytes, 1) !== 0xd8) return unreadable()
  let at = 2
  while (at < bytes.length) {
    if (u8(bytes, at) !== 0xff) return unreadable()
    const marker = u8(bytes, at + 1)
    if (marker === 0xff) {
      at += 1
      continue
    }
    if (marker === 0xd9) return unreadable()
    if (isStartOfFrame(marker)) {
      return checked(u16be(bytes, at + 7), u16be(bytes, at + 5))
    }
    const length = u16be(bytes, at + 2)
    if (length < 2) return unreadable()
    at += 2 + length
  }
  return unreadable()
}

function webpSize(bytes: Uint8Array) {
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return unreadable()
  const chunk = ascii(bytes, 12, 4)
  if (chunk === 'VP8 ') {
    return checked(u16le(bytes, 26) & 0x3fff, u16le(bytes, 28) & 0x3fff)
  }
  if (chunk === 'VP8L') {
    if (u8(bytes, 20) !== 0x2f) return unreadable()
    const bits =
      u8(bytes, 21) | (u8(bytes, 22) << 8) | (u8(bytes, 23) << 16) | (u8(bytes, 24) << 24)
    return checked(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff))
  }
  if (chunk === 'VP8X') {
    return checked(1 + u24le(bytes, 24), 1 + u24le(bytes, 27))
  }
  return unreadable()
}

interface Box {
  type: string
  bodyStart: number
  end: number
}

function readBox(bytes: Uint8Array, at: number, limit: number): Box {
  if (at + 8 > limit) return unreadable()
  let size = u32be(bytes, at)
  const type = ascii(bytes, at + 4, 4)
  let headerSize = 8
  if (size === 1) {
    if (u32be(bytes, at + 8) !== 0) return unreadable()
    size = u32be(bytes, at + 12)
    headerSize = 16
  } else if (size === 0) {
    size = limit - at
  }
  if (size < headerSize || at + size > limit) return unreadable()
  return { type, bodyStart: at + headerSize, end: at + size }
}

function findBox(bytes: Uint8Array, start: number, end: number, type: string): Box {
  let at = start
  while (at < end) {
    const box = readBox(bytes, at, end)
    if (box.type === type) return box
    at = box.end
  }
  return unreadable()
}

function hasAvifBrand(bytes: Uint8Array, ftyp: Box): boolean {
  const isAvif = (brand: string) => brand === 'avif' || brand === 'avis'
  if (isAvif(ascii(bytes, ftyp.bodyStart, 4))) return true
  for (let at = ftyp.bodyStart + 8; at + 4 <= ftyp.end; at += 4) {
    if (isAvif(ascii(bytes, at, 4))) return true
  }
  return false
}

function avifSize(bytes: Uint8Array) {
  const ftyp = readBox(bytes, 0, bytes.length)
  if (ftyp.type !== 'ftyp' || ftyp.end - ftyp.bodyStart < 8 || !hasAvifBrand(bytes, ftyp)) {
    return unreadable()
  }
  const meta = findBox(bytes, ftyp.end, bytes.length, 'meta')
  const iprp = findBox(bytes, meta.bodyStart + 4, meta.end, 'iprp')
  const ipco = findBox(bytes, iprp.bodyStart, iprp.end, 'ipco')
  const ispe = findBox(bytes, ipco.bodyStart, ipco.end, 'ispe')
  return checked(u32be(bytes, ispe.bodyStart + 4), u32be(bytes, ispe.bodyStart + 8))
}

export function imageSize(bytes: Uint8Array, kind: ImageKind): { width: number; height: number } {
  switch (kind) {
    case 'png':
      return pngSize(bytes)
    case 'jpeg':
      return jpegSize(bytes)
    case 'webp':
      return webpSize(bytes)
    case 'avif':
      return avifSize(bytes)
  }
}
