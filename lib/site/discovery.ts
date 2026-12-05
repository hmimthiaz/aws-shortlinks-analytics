import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { SUPPORTED_PROTOCOL_VERSIONS } from '../../functions/mcp/rpc.js'
import { toolDefinitions } from '../../functions/mcp/tools.js'
import { skillName } from '../../src/shared/site-pages.js'

const packageJson = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { name: string; version: string }

const SKILLS_SCHEMA = 'https://schemas.agentskills.io/discovery/0.2.0/schema.json'
const TRANSPORT = 'streamable-http'

export interface DiscoveryOptions {
  domain: string
  mcpHost: string
}

function urls({ domain, mcpHost }: DiscoveryOptions) {
  return {
    endpoint: `https://${mcpHost}/mcp`,
    resourceMetadata: `https://${mcpHost}/.well-known/oauth-protected-resource`,
    serverMetadata: `https://${mcpHost}/.well-known/oauth-authorization-server`,
    page: `https://${domain}/mcp`,
  }
}

function apiCatalog(o: DiscoveryOptions): string {
  const u = urls(o)
  return JSON.stringify({
    linkset: [
      {
        anchor: u.endpoint,
        'service-desc': [{ href: u.resourceMetadata, type: 'application/json' }],
        'service-doc': [{ href: u.page, type: 'text/html' }],
        'service-meta': [{ href: u.serverMetadata, type: 'application/json' }],
      },
    ],
  })
}

function serverCard(o: DiscoveryOptions): string {
  const u = urls(o)
  const serverInfo = {
    name: packageJson.name,
    title: `${o.domain} URL shortener`,
    version: packageJson.version,
  }
  return JSON.stringify({
    ...serverInfo,
    description: `Create and manage your ${o.domain} short links and see their clicks.`,
    websiteUrl: u.page,
    serverInfo,
    transport: { type: TRANSPORT, endpoint: u.endpoint },
    remotes: [
      { type: TRANSPORT, url: u.endpoint, supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS },
    ],
    capabilities: { tools: {} },
    authentication: {
      required: true,
      schemes: ['oauth2'],
      protectedResourceMetadata: u.resourceMetadata,
    },
    tools: toolDefinitions(),
  })
}

function skillDescription(domain: string): string {
  return `Create, change and track ${domain} short links through its MCP server.`
}

function skill(o: DiscoveryOptions): string {
  const u = urls(o)
  const tools = toolDefinitions().map(({ name, description }) => `- \`${name}\`: ${description}`)
  return [
    '---',
    `name: ${skillName(o.domain)}`,
    `description: ${skillDescription(o.domain)}`,
    '---',
    '',
    `# ${o.domain} URL shortener`,
    '',
    `Members of ${o.domain} can manage their own short links from an AI app through its MCP server.`,
    '',
    '## Connect',
    '',
    `1. Add a custom MCP server (streamable HTTP) with the address ${u.endpoint}.`,
    `2. Sign in with Google as your ${o.domain} account.`,
    '3. Approve the app.',
    '',
    `Setup steps for each app: ${u.page}`,
    '',
    '## Tools',
    '',
    ...tools,
    '',
    '## Limits',
    '',
    `Per-member and site-wide limits apply: ${u.page}#fair-use`,
    '',
  ].join('\n')
}

function skillsIndex(o: DiscoveryOptions, skillBody: string): string {
  const name = skillName(o.domain)
  return JSON.stringify({
    $schema: SKILLS_SCHEMA,
    skills: [
      {
        name,
        type: 'skill-md',
        description: skillDescription(o.domain),
        url: `/.well-known/agent-skills/${name}/SKILL.md`,
        digest: `sha256:${createHash('sha256').update(skillBody).digest('hex')}`,
      },
    ],
  })
}

export function discoveryFiles(o: DiscoveryOptions): Map<string, string> {
  const skillBody = skill(o)
  return new Map([
    ['well-known/api-catalog.json', apiCatalog(o)],
    ['well-known/mcp-server-card.json', serverCard(o)],
    ['well-known/agent-skills/index.json', skillsIndex(o, skillBody)],
    [`well-known/agent-skills/${skillName(o.domain)}/SKILL.md`, skillBody],
  ])
}
