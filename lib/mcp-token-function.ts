import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const FILES = { signature: 'mcp-token.js', shape: 'mcp-token-shape.js' } as const
const HOST_PATTERN = /^[a-z0-9.-]{1,253}$/

function fill(code: string, placeholder: string, value: string): string {
  if (!code.includes(placeholder)) throw new Error(`MCP token function is missing ${placeholder}`)
  return code.split(placeholder).join(value)
}

export function mcpTokenFunctionCode(mcpHost: string, mode: 'signature' | 'shape'): string {
  if (!HOST_PATTERN.test(mcpHost)) throw new Error(`Invalid MCP host: ${mcpHost}`)
  const path = fileURLToPath(new URL(`./cloudfront-functions/${FILES[mode]}`, import.meta.url))
  const code = fill(readFileSync(path, 'utf8'), '__AUDIENCE__', `https://${mcpHost}/mcp`)
  return fill(code, '__METADATA__', `https://${mcpHost}/.well-known/oauth-protected-resource`)
}

export function mcpTokenMode(plan: 'free' | 'pro'): 'signature' | 'shape' {
  return plan === 'pro' ? 'signature' : 'shape'
}
