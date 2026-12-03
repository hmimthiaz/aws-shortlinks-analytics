import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadSiteContent, NEUTRAL_SITE, sitePath } from '../config/site-load.js'

const be32 = (value: number) => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
]

function png(width: number, height: number, padding = 0) {
  return Buffer.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...be32(13),
    ...[...'IHDR'].map((char) => char.charCodeAt(0)),
    ...be32(width),
    ...be32(height),
    ...[8, 6, 0, 0, 0],
    ...new Array<number>(padding).fill(0),
  ])
}

function setup(content: unknown, assets: Record<string, Buffer> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'site-load-'))
  const path = join(dir, 'site.json')
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
  mkdirSync(join(dir, 'site-assets'))
  for (const [name, bytes] of Object.entries(assets)) {
    writeFileSync(join(dir, 'site-assets', name), bytes)
  }
  return path
}

const imageBlock = { type: 'image', src: 'pic.png', alt: 'A picture' }

describe('loadSiteContent', () => {
  it('returns the neutral site when the file is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-load-'))
    expect(loadSiteContent(join(dir, 'site.json'))).toBe(NEUTRAL_SITE)
  })

  it('lets SHORTLINKS_SITE override the path', () => {
    expect(sitePath({ SHORTLINKS_SITE: '/tmp/x.json' })).toBe('/tmp/x.json')
  })

  it('loads the test fixture', () => {
    expect(loadSiteContent('test/fixtures/site.json').content.sourceUrl).toBeDefined()
  })

  it('rejects malformed JSON', () => {
    expect(() => loadSiteContent(setup('{nope'))).toThrow('Cannot read site content')
  })

  it('names an unknown key', () => {
    expect(() => loadSiteContent(setup({ bogus: 1 }))).toThrow(/Invalid site content[\s\S]*bogus/)
  })

  it('names a missing referenced image', () => {
    const path = setup({ about: { blocks: [imageBlock] } })
    expect(() => loadSiteContent(path)).toThrow(/about\.blocks\.0\.src[\s\S]*file not found/)
  })

  it('rejects an image above 1 MB', () => {
    const path = setup({ socialImage: 'big.png' }, { 'big.png': png(1, 1, 1_048_576) })
    expect(() => loadSiteContent(path)).toThrow('larger than 1 MB')
  })

  it('rejects more than 20 files', () => {
    const assets: Record<string, Buffer> = {}
    for (let i = 0; i < 21; i += 1) assets[`f${i}.png`] = png(1, 1)
    expect(() => loadSiteContent(setup({}, assets))).toThrow('more than 20 files')
  })

  it('rejects bytes that do not match the extension', () => {
    const path = setup({ socialImage: 'me.jpg' }, { 'me.jpg': png(1, 1) })
    expect(() => loadSiteContent(path)).toThrow('not a readable jpeg image')
  })

  it('reads size and type of a referenced image', () => {
    const path = setup({ operator: { photo: 'me.png' } }, { 'me.png': png(30, 20) })
    const image = loadSiteContent(path).images.get('me.png')
    expect(image).toMatchObject({ width: 30, height: 20, contentType: 'image/png' })
  })

  it('reports the file date as updatedAt', () => {
    const path = setup({})
    const date = new Date('2026-03-04T10:00:00Z')
    utimesSync(path, date, date)
    expect(loadSiteContent(path).updatedAt).toBe('2026-03-04')
  })

  it('formats updatedAt as a date', () => {
    expect(loadSiteContent(setup({})).updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})
