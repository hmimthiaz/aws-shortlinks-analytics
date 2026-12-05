import { describe, expect, it } from 'vitest'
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
