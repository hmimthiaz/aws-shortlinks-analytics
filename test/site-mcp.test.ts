import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { NEUTRAL_SITE } from '../config/site-load.js'
import { renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'

const MCP = { host: 'mcp.example.com', paused: false, callsPerDay: 20_000 }

const values = (more: Partial<SiteValues> = {}): SiteValues => ({
  domain: 'example.com',
  contactEmail: 'c@example.com',
  operatorName: 'Example Operator',
  mailDomain: 'mail.example.com',
  limits: {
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
  },
  appHost: 'app.example.com',
  invitesEnabled: false,
  emailsEnabled: false,
  passUtmTags: true,
  site: NEUTRAL_SITE,
  year: 2026,
  ...more,
})

function mcpPage(siteValues: SiteValues): string {
  const page = renderSite(SITE_DIR, siteValues).get('mcp.html')
  if (page === undefined) throw new Error('mcp.html not rendered')
  return page
}

function fairUseCells(html: string): string[] {
  const table = /id="fair-use"[\s\S]*?<table[\s\S]*?<\/table>/.exec(html)?.[0] ?? ''
  return [...table.matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map(([, cell = '']) => cell)
}

describe('public MCP page', () => {
  it('is not uploaded while MCP is unpublished', () => {
    expect(renderSite(SITE_DIR, values()).has('mcp.html')).toBe(false)
  })

  it('is uploaded once MCP is published', () => {
    expect(renderSite(SITE_DIR, values({ mcp: MCP })).has('mcp.html')).toBe(true)
  })

  it('gives the address, the limits and the steps for each app', () => {
    const html = mcpPage(values({ mcp: MCP }))
    expect(html).toContain('https://mcp.example.com/mcp')
    expect(fairUseCells(html)).toEqual(
      expect.arrayContaining(['20', '100', '200', '50', '3', '150']),
    )
    for (const app of ['Claude', 'ChatGPT', 'VS Code', 'Claude Code']) {
      expect(html).toContain(`>${app}<`)
    }
    expect(html).not.toContain('Cursor')
    expect(html).toContain('id="privacy"')
    expect(html).not.toContain('The connector is paused right now.')
  })

  it('never mentions admin, on the page or its Markdown copy', () => {
    const site = renderSite(SITE_DIR, values({ mcp: MCP }))
    expect(site.get('mcp.html')).not.toMatch(/admin/i)
    expect(site.get('mcp.md')).toBeDefined()
    expect(site.get('mcp.md')).not.toMatch(/admin/i)
    expect(site.get('mcp.html')).toContain('The same limits apply to everyone.')
  })

  it('numbers the two setup steps and heads the rest What it does and Limits', () => {
    const html = mcpPage(values({ mcp: MCP }))
    const headings = [...html.matchAll(/<h2 id="([^"]+)">([^<]+)<\/h2>/g)].map((m) => m[2])
    expect(headings).toEqual([
      '1. Copy the address',
      '2. Add it to your app',
      'What it does',
      'Limits',
      'Privacy',
    ])
    expect(html).toContain('id="fair-use">Limits</h2>')
  })

  it('shows the address in one code box with no chip inside', () => {
    const html = mcpPage(values({ mcp: MCP }))
    expect(
      html.match(/<pre[^>]*><code>https:\/\/mcp\.example\.com\/mcp<\/code><\/pre>/g),
    ).toHaveLength(1)
  })

  it('shows one app at a time with radio tabs that need no script, the first checked', () => {
    const html = mcpPage(values({ mcp: MCP }))
    const radios = [...html.matchAll(/<input type="radio" name="app" id="(app-\d)"( checked)?/g)]
    expect(radios.map((m) => m[1])).toEqual(['app-1', 'app-2', 'app-3', 'app-4', 'app-5'])
    expect(radios.map((m) => Boolean(m[2]))).toEqual([true, false, false, false, false])
    const labels = [...html.matchAll(/<label for="(app-\d)"[^>]*>([^<]+)<\/label>/g)]
    expect(labels.map((m) => [m[1], m[2]])).toEqual([
      ['app-1', 'Claude'],
      ['app-2', 'ChatGPT'],
      ['app-3', 'Claude Code'],
      ['app-4', 'VS Code'],
      ['app-5', 'Other apps'],
    ])
    expect(html.match(/class="app-panel"/g)).toHaveLength(5)
    const tabs = /class="app-tabs[\s\S]*?<h2/.exec(html)?.[0] ?? ''
    expect(tabs).toContain('class="app-panels')
    expect(tabs).not.toMatch(/<script|\son[a-z]+=/)
  })

  it('gives the Claude Code command its own code block and bolds OAuth everywhere', () => {
    const html = mcpPage(values({ mcp: MCP }))
    expect(html).toMatch(
      /<pre[^>]*><code>claude mcp add --transport http example https:\/\/mcp\.example\.com\/mcp<\/code><\/pre>/,
    )
    const steps = /class="app-panels[\s\S]*?<h2/.exec(html)?.[0] ?? ''
    expect(steps.match(/OAuth/g)?.length).toBeGreaterThanOrEqual(3)
    expect(steps.match(/OAuth/g)?.length).toBe(steps.match(/<strong>OAuth<\/strong>/g)?.length)
  })

  it('gives the address and the Claude Code command a Copy button that starts hidden', () => {
    const html = mcpPage(values({ mcp: MCP }))
    const copied = [
      ...html.matchAll(
        /<pre[^>]*><code>([^<]+)<\/code><\/pre>\s*<button type="button" class="btn btn-ghost btn-xs[^"]*" data-copy hidden>Copy<\/button>/g,
      ),
    ].map((m) => m[1])
    expect(copied).toEqual([
      'https://mcp.example.com/mcp',
      'claude mcp add --transport http example https://mcp.example.com/mcp',
    ])
    expect(html.match(/<[^>]+ data-copy-status[^>]*>/g)).toEqual([
      '<p class="sr-only" role="status" data-copy-status>',
    ])
    expect(html.match(/<script src="\/site\/assets\/copy\.js" defer><\/script>/g)).toHaveLength(1)
  })

  it('keeps the Copy buttons out of the Markdown copy', () => {
    expect(renderSite(SITE_DIR, values({ mcp: MCP })).get('mcp.md')).not.toContain('Copy</')
  })

  it('puts what it can and cannot do side by side', () => {
    const html = mcpPage(values({ mcp: MCP }))
    expect(html).toMatch(/sm:grid-cols-2[^>]*>\s*<div[^>]*>\s*<h3[^>]*>It can<\/h3>/)
    expect(html).toContain(">It can't</h3>")
    expect(html).toContain('Choose a custom short code')
    expect(html).not.toContain('Choose custom short codes')
  })

  it('ends the limits with who they apply to and where to disconnect', () => {
    const html = mcpPage(values({ mcp: MCP }))
    const limits = /id="fair-use"[\s\S]*?<h2/.exec(html)?.[0] ?? ''
    expect(limits).toMatch(/<\/table>[\s\S]*The same limits apply to everyone\./)
    expect(limits).toContain('Account → Connected apps')
  })

  it('compiles the radio tab rules for every app into the site CSS', () => {
    const css = renderSite(SITE_DIR, values({ mcp: MCP })).get('assets/site.css') ?? ''
    expect(css).toMatch(/\.app-panel[,{][^}]*display:none/)
    expect(css).toContain('input:first-of-type:checked~.app-panels>:first-child')
    for (const n of [2, 3, 4, 5]) {
      expect(css).toContain(`input:nth-of-type(${n}):checked~.app-panels>:nth-child(${n})`)
    }
  })

  it('has one tab, focus and panel rule in site.css for each app on the page', () => {
    const apps = mcpPage(values({ mcp: MCP })).match(/<input type="radio" name="app"/g)?.length
    const css = readFileSync('site/site.css', 'utf8')
    const each = Array.from({ length: apps ?? 0 }, (_, i) => i + 1)
    for (const state of [
      'checked ~ .app-tablist',
      'focus-visible ~ .app-tablist',
      'checked ~ .app-panels',
    ]) {
      const pattern = new RegExp(
        `input:nth-of-type\\((\\d+)\\):${state} > :nth-child\\(\\1\\)`,
        'g',
      )
      expect([...css.matchAll(pattern)].map((m) => Number(m[1]))).toEqual(each)
    }
  })

  it('shows the paused alert while MCP is paused', () => {
    const html = mcpPage(values({ mcp: { ...MCP, paused: true } }))
    expect(html).toContain('The connector is paused right now. Your links keep working.')
  })

  it('says apps that run inside a web page are refused', () => {
    expect(mcpPage(values({ mcp: MCP }))).toContain('web page')
  })

  it('fills the table from the configured limits', () => {
    const base = values({ mcp: MCP })
    const html = mcpPage({
      ...base,
      limits: { ...base.limits, mcpCallsPerMemberPerDay: 150, linkChecksPerMemberPerDay: 1500 },
    })
    expect(fairUseCells(html)).toEqual(expect.arrayContaining(['150', '1,500']))
    expect(fairUseCells(html)).not.toContain('200')
  })
})
