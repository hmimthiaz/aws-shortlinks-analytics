import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SOCIAL_NETWORKS } from '../config/site-schema.js'
import {
  fillIcons,
  githubMark,
  flagSvg,
  HEART_SVG,
  lucideIcon,
  SOCIAL_LABELS,
  socialIcon,
} from '../lib/site/icons.js'
import type { SocialNetwork } from '../config/site-schema.js'

const vendor = new URL('../vendor/', import.meta.url).pathname

const svgFiles = (dir: string): string[] =>
  readdirSync(join(vendor, dir))
    .filter((file) => file.endsWith('.svg'))
    .map((file) => join(vendor, dir, file))

describe('vendored SVGs', () => {
  const files = [
    ...svgFiles('simple-icons'),
    ...svgFiles('font-awesome'),
    ...svgFiles('flag-icons/4x3'),
  ]

  it('finds the vendored files', () => {
    expect(files.length).toBeGreaterThan(200)
  })

  it('contain nothing executable or external', () => {
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      expect(text, file).not.toContain('<script')
      expect(text, file).not.toMatch(/\son[a-z]+=/i)
      expect(text, file).not.toContain('href="http')
      expect(text, file).not.toContain('<foreignObject')
    }
  })
})

describe('lucide icons', () => {
  it('fills a named icon with classes', () => {
    const html = fillIcons('{{ICON:shield-check|size-5}}')
    expect(html.match(/<svg/g)).toHaveLength(1)
    expect(html).toContain('class="size-5"')
    expect(html).toContain('aria-hidden="true"')
  })

  it('defaults the class and throws on an unknown name', () => {
    expect(fillIcons('{{ICON:globe}}')).toContain('class="size-4"')
    expect(() => lucideIcon('no-such-icon')).toThrow('Unknown icon: no-such-icon')
  })
})

describe('social icons', () => {
  it.each(Object.keys(SOCIAL_LABELS) as SocialNetwork[])(
    'renders %s without a title',
    (network) => {
      const svg = socialIcon(network)
      expect(svg).toContain('<svg')
      expect(svg).not.toContain('<title>')
    },
  )
})

describe('heart and flags', () => {
  it('labels the heart', () => {
    expect(HEART_SVG).toContain('aria-label="love"')
  })

  it('renders a flag with a name and no root size or id', () => {
    const svg = flagSvg('ae')
    expect(svg).toContain('aria-label="United Arab Emirates"')
    const root = /<svg[^>]*>/.exec(svg)?.[0] ?? ''
    expect(root).not.toMatch(/\sid=/)
    expect(root).not.toMatch(/\swidth=/)
    expect(root).not.toMatch(/\sheight=/)
  })

  it('throws on unknown or uppercase codes', () => {
    expect(() => flagSvg('zz')).toThrow('Unknown flag code: zz')
    expect(() => flagSvg('AE')).toThrow('Unknown flag code: AE')
  })

  it('labels every social network and draws the GitHub mark', () => {
    expect(Object.keys(SOCIAL_LABELS).sort()).toEqual([...SOCIAL_NETWORKS].sort())
    expect(githubMark('size-4')).toBe(socialIcon('github', 'size-4'))
  })
})
