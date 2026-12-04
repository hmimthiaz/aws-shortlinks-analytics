import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadSiteContent } from '../config/site-load.js'
import { siteContentSchema } from '../config/site-schema.js'
import { blockPaths, keyPaths } from './helpers/schema-keys.js'

const EXAMPLE = 'config/site.example.json'
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const hasPath = (value: unknown, parts: string[]): boolean => {
  const [head, ...rest] = parts
  if (head === undefined) return true
  const isArray = head.endsWith('[]')
  const key = isArray ? head.slice(0, -2) : head
  if (typeof value !== 'object' || value === null || !(key in value)) return false
  const child = (value as Record<string, unknown>)[key]
  if (!isArray) return hasPath(child, rest)
  return Array.isArray(child) && child.some((item) => hasPath(item, rest))
}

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

  it('covers every schema key except the image ones', () => {
    const example = JSON.parse(readFileSync(EXAMPLE, 'utf8')) as unknown
    const skipped = ['socialImage', 'operator.photo']
    const missing = keyPaths(siteContentSchema)
      .filter((path) => !skipped.includes(path))
      .filter((path) => !hasPath(example, path.split('.')))
    expect(missing).toEqual([])
  })

  it('shows every non-image block field', () => {
    const example = JSON.parse(readFileSync(EXAMPLE, 'utf8')) as {
      about: { blocks: Record<string, unknown>[] }
    }
    const missing = blockPaths(siteContentSchema)
      .filter((path) => !path.startsWith('image.'))
      .filter((path) => {
        const [type, ...rest] = path.split('.')
        return !example.about.blocks
          .filter((block) => block.type === type)
          .some((block) => hasPath(block, rest))
      })
    expect(missing).toEqual([])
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
