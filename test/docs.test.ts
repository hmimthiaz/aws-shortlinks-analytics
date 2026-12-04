import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { deployConfigSchema } from '../config/schema.js'
import { siteContentSchema } from '../config/site-schema.js'
import { blockPaths, keyPaths } from './helpers/schema-keys.js'

const root = resolve(import.meta.dirname, '..')
const read = (file: string) => readFileSync(join(root, file), 'utf8')
const skipped = new Set(['docs/personal', 'docs/superpowers'])

function markdownIn(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = `${dir}/${name}`
    if (skipped.has(path)) return []
    if (statSync(join(root, path)).isDirectory()) return markdownIn(path)
    return path.endsWith('.md') ? [path] : []
  })
}

const docsFiles = markdownIn('docs')
const rootFiles = ['README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md']

describe('docs', () => {
  it('document every deploy and site setting', () => {
    const configuration = read('docs/configuration.md')
    const siteContent = read('docs/site-content.md')
    const missingDeploy = keyPaths(deployConfigSchema).filter(
      (p) => !configuration.includes(`\`${p}\``),
    )
    const siteKeys = [...keyPaths(siteContentSchema), ...blockPaths(siteContentSchema)]
    const missingSite = siteKeys.filter((p) => !siteContent.includes(`\`${p}\``))
    expect(missingDeploy).toEqual([])
    expect(missingSite).toEqual([])
  })

  it('resolve every relative link', () => {
    const broken = [...rootFiles, ...docsFiles].flatMap((file) =>
      [
        ...read(file)
          .replace(/`[^`]*`/g, '')
          .matchAll(/\]\(([^)\s]+)\)/g),
      ].flatMap(([, link = '']) => {
        if (/^(https?:|mailto:|#)/.test(link)) return []
        const target = link.split('#')[0] ?? ''
        return existsSync(resolve(root, dirname(file), target)) ? [] : [`${file} -> ${link}`]
      }),
    )
    expect(broken).toEqual([])
  })

  it('give the changelog the package version', () => {
    const { version } = JSON.parse(read('package.json')) as { version: string }
    expect(read('CHANGELOG.md')).toContain(`## [${version}]`)
  })

  it('name no deployment in docs', () => {
    const named = docsFiles.filter((file) => /dxb\.io|imthi/i.test(read(file)))
    expect(named).toEqual([])
  })
})
