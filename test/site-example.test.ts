import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadSiteContent } from '../config/site-load.js'
import { siteContentSchema } from '../config/site-schema.js'

const EXAMPLE = 'config/site.example.json'
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const temps: string[] = []

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'site-example-'))
  temps.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('config/site.example.json', () => {
  it('loads without assets', () => {
    expect(() => loadSiteContent(EXAMPLE)).not.toThrow()
  })

  it('covers every top-level schema key except socialImage', () => {
    const { content } = loadSiteContent(EXAMPLE)
    const expected = Object.keys(siteContentSchema.shape).filter((key) => key !== 'socialImage')
    expect(Object.keys(content).sort()).toEqual(expected.sort())
  })

  it('loads image fields with their files from site-assets', () => {
    const dir = tempDir()
    const example = JSON.parse(readFileSync(EXAMPLE, 'utf8')) as Record<string, unknown>
    const operator = example.operator as Record<string, unknown>
    const site = { ...example, socialImage: 'card.png', operator: { ...operator, photo: 'me.png' } }
    writeFileSync(join(dir, 'site.json'), JSON.stringify(site))
    mkdirSync(join(dir, 'site-assets'))
    for (const name of ['card.png', 'me.png']) {
      writeFileSync(join(dir, 'site-assets', name), Buffer.from(PNG_1X1, 'base64'))
    }

    const loaded = loadSiteContent(join(dir, 'site.json'))
    expect([...loaded.images.keys()].sort()).toEqual(['card.png', 'me.png'])
  })
})
