import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE } from '../config/site-load.js'
import { SITE_DIR, renderSite } from '../lib/site-bucket.js'

const limits = {
  inviteExpiryDays: 3,
  inviteMemoryDays: 90,
  pendingRequestDays: 14,
  rejectionCooldownDays: 30,
  strangerCleanupDays: 7,
  deletedLinkRecoveryDays: 7,
  deletedAccountRecoveryDays: 1,
  editCooldownHours: 24,
  recheckIntervalDays: 7,
  contactMessageDays: 90,
  linksPerUserPerDay: 20,
  linkChecksPerMemberPerDay: 150,
  mcpCallsPerMemberPerMinute: 20,
  mcpCallsPerMemberPerHour: 100,
  mcpCallsPerMemberPerDay: 200,
  mcpStatsCallsPerMemberPerDay: 50,
  mcpConnectionsPerMember: 3,
}

const css = renderSite(SITE_DIR, {
  domain: 'example.com',
  contactEmail: 'c@example.com',
  operatorName: 'Example Operator',
  mailDomain: 'mail.example.com',
  limits,
  appHost: 'app.example.com',
  invitesEnabled: false,
  emailsEnabled: false,
  passUtmTags: true,
  site: NEUTRAL_SITE,
  year: 2026,
}).get('assets/site.css')

function channel(value: number): number {
  const c = value / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16)))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastWithWhite(hex: string): number {
  return 1.05 / (luminance(hex) + 0.05)
}

describe('site.css', () => {
  const source = readFileSync(join(SITE_DIR, 'site.css'), 'utf8')

  it.each(['info', 'success', 'warning', 'error'])(
    'keeps white text on the %s colour readable',
    (name) => {
      const hex = new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(source)?.[1]
      expect(hex).toBeDefined()
      expect(contrastWithWhite(hex ?? '#ffffff')).toBeGreaterThanOrEqual(4.5)
    },
  )

  it('compiles the light site theme with the custom layer', () => {
    expect(css).toMatch(/^\/\*! tailwindcss/)
    expect(css).toContain('.hero-glow')
    expect(css).toContain('.consent-actions')
    expect(css).toMatch(/--color-primary:\s*#0a0a0a/)
  })

  it('shows the short link field for the harm and misuse topics', () => {
    expect(css).toContain('input[value=harm]:checked')
    expect(css).toContain('input[value=misuse]:checked')
  })

  it('styles inline code in legal text as a chip, never code inside a pre', () => {
    expect(css).toMatch(/\.legal :not\(pre\) ?> ?code\s*\{/)
    expect(css).not.toMatch(/\.legal code\s*\{/)
  })

  it('is light only', () => {
    expect(css).toMatch(/color-scheme:\s*light/)
    expect(css).not.toMatch(/prefers-color-scheme:\s*dark/)
  })

  it('self-hosts Inter as the sans font, swapped in while loading', () => {
    expect(css).toMatch(/src:\s*url\(["']?\/site\/assets\/fonts\/inter-latin\.woff2/)
    expect(css).toMatch(/font-display:\s*swap/)
    expect(css).toMatch(/--font-sans:\s*["']Inter["']/)
  })

  it('ships the Inter woff2 with the wOF2 signature', () => {
    const font = readFileSync(join(SITE_DIR, 'assets/fonts/inter-latin.woff2'))
    expect(font.subarray(0, 4).toString('latin1')).toBe('wOF2')
  })

  it('keeps the cookie banner fixed above content pages and the sticky header', () => {
    const flow = /body\.has-page-top\s*>\s*\*?([^{]*)\{[^}]*position:\s*relative/.exec(css ?? '')
    expect(flow?.[1]).toContain(':not(.consent)')
    const banner = /\.consent\s*\{([^}]*)\}/.exec(css ?? '')?.[1] ?? ''
    expect(banner).toMatch(/position:\s*fixed/)
    expect(Number(/z-index:\s*(\d+)/.exec(banner)?.[1])).toBeGreaterThan(40)
  })

  it('never loops an animation', () => {
    expect(source).not.toContain('infinite')
  })

  it('keeps animation-timeline inside the @supports (animation-timeline: view()) block', () => {
    const guard = '@supports (animation-timeline: view()) {'
    const start = source.indexOf(guard)
    expect(start).toBeGreaterThan(-1)
    let depth = 0
    let end = start + guard.length - 1
    for (; end < source.length; end++) {
      if (source[end] === '{') depth++
      if (source[end] === '}' && --depth === 0) break
    }
    const outside = source.slice(0, start) + source.slice(end + 1)
    expect(outside).not.toContain('animation-timeline')
    expect(source.slice(start, end)).toContain('animation-timeline: view()')
  })

  it('compiles every class used in an icon token (Tailwind skips {{…}})', () => {
    const sources = ['site', 'lib/site'].flatMap((dir) =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.(html|ts)$/.test(f))
        .map((f) => readFileSync(join(dir, f), 'utf8')),
    )
    const classes = sources.flatMap((text) =>
      [...text.matchAll(/\{\{ICON:[a-z0-9-]+\|([^}]+)\}\}/g)].flatMap(
        (m) => m[1]?.split(/\s+/) ?? [],
      ),
    )
    for (const cls of new Set(classes)) {
      expect(css, cls).toContain(`.${cls.replace(/[\\.:/[\]]/g, '\\$&')}`)
    }
  })
})
