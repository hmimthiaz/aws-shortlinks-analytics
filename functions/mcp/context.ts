import type { Limits } from '../../config/schema.js'
import type { RuntimeSettings } from '../../src/shared/settings.js'

export interface McpSite {
  domain: string
  mcpHost: string
  appOrigin: string
  timeZone: string
  limits: Limits
  callsPerDay: number
  published: boolean
}

export function mcpSiteFromSettings(settings: RuntimeSettings): McpSite {
  if (!settings.mcp) throw new Error('MCP is not enabled in SETTINGS')
  return {
    domain: settings.domain,
    mcpHost: settings.mcp.host,
    appOrigin: settings.appOrigin,
    timeZone: settings.timeZone,
    limits: settings.limits,
    callsPerDay: settings.mcp.callsPerDay,
    published: settings.mcp.published,
  }
}
