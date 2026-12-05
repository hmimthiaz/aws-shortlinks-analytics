import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE } from '../config/site-load.js'
import { SUPPORTED_PROTOCOL_VERSIONS } from '../functions/mcp/rpc.js'
import { toolDefinitions } from '../functions/mcp/tools.js'
import { discoveryFiles } from '../lib/site/discovery.js'
import { renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'
import { siteRoutes, skillName } from '../src/shared/site-pages.js'

const DOMAIN = 'example.com'
const MCP_HOST = 'mcp.example.com'
const SKILL_KEY = `well-known/agent-skills/${skillName(DOMAIN)}/SKILL.md`

const values = (more: Partial<SiteValues> = {}): SiteValues => ({
  domain: DOMAIN,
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

const files = discoveryFiles({ domain: DOMAIN, mcpHost: MCP_HOST })

function file(key: string): string {
  const body = files.get(key)
  if (body === undefined) throw new Error(`${key} not generated`)
  return body
}

const discoveryKeys = (o: { mcpPublished: boolean }) =>
  siteRoutes({ domain: DOMAIN, ...o })
    .filter((route) => route.kind === 'discovery')
    .map((route) => route.key)

describe('discovery files', () => {
  it('match the route manifest discovery keys', () => {
    expect(new Set(files.keys())).toEqual(new Set(discoveryKeys({ mcpPublished: true })))
  })

  it('are not uploaded while MCP is unpublished', () => {
    const rendered = renderSite(SITE_DIR, values())
    expect([...rendered.keys()].filter((key) => key.startsWith('well-known/'))).toEqual([])
    expect(discoveryKeys({ mcpPublished: false })).toEqual([])
  })

  it('are uploaded with their exact bodies once MCP is published', () => {
    const rendered = renderSite(SITE_DIR, values({ mcp: { host: MCP_HOST, paused: false } }))
    for (const [key, body] of files) expect(rendered.get(key)).toBe(body)
  })

  it('give an RFC 9727 API catalog anchored at the MCP endpoint', () => {
    const catalog = JSON.parse(file('well-known/api-catalog.json')) as {
      linkset: Record<string, unknown>[]
    }
    expect(catalog.linkset[0]).toEqual({
      anchor: 'https://mcp.example.com/mcp',
      'service-desc': [
        {
          href: 'https://mcp.example.com/.well-known/oauth-protected-resource',
          type: 'application/json',
        },
      ],
      'service-doc': [{ href: 'https://example.com/mcp', type: 'text/html' }],
      'service-meta': [
        {
          href: 'https://mcp.example.com/.well-known/oauth-authorization-server',
          type: 'application/json',
        },
      ],
    })
  })

  it('give a server card with the transport, OAuth and every tool the server lists', () => {
    const card = JSON.parse(file('well-known/mcp-server-card.json')) as {
      title: string
      serverInfo: { name: string; title: string; version: string }
      transport: { type: string; endpoint: string }
      remotes: { type: string; url: string; supportedProtocolVersions: string[] }[]
      capabilities: Record<string, unknown>
      authentication: { protectedResourceMetadata: string }
      tools: { name: string }[]
    }
    expect(card.serverInfo.name).toBe('aws-shortlinks-analytics')
    expect(card.title).toBe('example.com URL shortener')
    expect(card.serverInfo.title).toBe('example.com URL shortener')
    expect(card.serverInfo.version).toMatch(/^\d+\.\d+\.\d+/)
    expect(card.transport).toEqual({
      type: 'streamable-http',
      endpoint: 'https://mcp.example.com/mcp',
    })
    expect(card.remotes).toEqual([
      {
        type: 'streamable-http',
        url: 'https://mcp.example.com/mcp',
        supportedProtocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
      },
    ])
    expect(card.capabilities).toEqual({ tools: {} })
    expect(card.authentication.protectedResourceMetadata).toBe(
      'https://mcp.example.com/.well-known/oauth-protected-resource',
    )
    expect(card.tools).toHaveLength(8)
    expect(card.tools.map((tool) => tool.name)).toEqual(toolDefinitions().map((t) => t.name))
    expect(card.tools).toEqual(JSON.parse(JSON.stringify(toolDefinitions())))
  })

  it('give a skill with frontmatter, the address, the tools and the limits link', () => {
    const skill = file(SKILL_KEY)
    expect(skill).toMatch(
      new RegExp(`^---\\nname: ${skillName(DOMAIN)}\\ndescription: [^\\n]+\\.\\n---\\n`),
    )
    expect(skill).toContain('\n# example.com URL shortener\n')
    expect(skill).toContain('https://mcp.example.com/mcp')
    expect(skill).toContain('Google')
    expect(skill).toContain('https://example.com/mcp#fair-use')
    for (const tool of toolDefinitions()) expect(skill).toContain(`\`${tool.name}\``)
  })

  it('index the skill with the sha256 of the exact SKILL.md bytes', () => {
    const skillBody = file(SKILL_KEY)
    const index = JSON.parse(file('well-known/agent-skills/index.json')) as {
      $schema: string
      skills: { name: string; type: string; description: string; url: string; digest: string }[]
    }
    expect(index.$schema).toBe('https://schemas.agentskills.io/discovery/0.2.0/schema.json')
    expect(index.skills).toHaveLength(1)
    const [entry] = index.skills
    expect(entry?.name).toBe(skillName(DOMAIN))
    expect(entry?.type).toBe('skill-md')
    expect(entry?.url).toBe(`/.well-known/agent-skills/${skillName(DOMAIN)}/SKILL.md`)
    expect(entry?.description).toBe(/\ndescription: ([^\n]+)\n/.exec(skillBody)?.[1])
    expect(entry?.digest).toBe(`sha256:${createHash('sha256').update(skillBody).digest('hex')}`)
  })
})

describe('skillName', () => {
  it('keeps to the Agent Skills naming rules for any domain', () => {
    expect(skillName('example.com')).toBe('example-com-links')
    expect(skillName('xn--bcher-kva.example')).toBe('xn-bcher-kva-example-links')
    const long = skillName(`${'a'.repeat(70)}.io`)
    expect(long.length).toBeLessThanOrEqual(64)
    expect(long).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    expect(long.endsWith('-links')).toBe(true)
  })
})
