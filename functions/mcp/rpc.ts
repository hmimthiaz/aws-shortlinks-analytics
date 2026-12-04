import { z } from 'zod'
import type { McpResult } from './http.js'

export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
]

export interface ToolResult {
  content: { type: 'text'; text: string }[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

export interface ToolSet {
  list(): unknown[]
  call(name: string, args: Record<string, unknown>): Promise<ToolResult | undefined>
}

export interface RpcDeps {
  domain: string
  published: boolean
  serverVersion: string
  tools: ToolSet
}

export type RpcMessage = { method: string; id?: string | number; params?: unknown }

const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602

const messageSchema = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.string(),
  id: z.union([z.string(), z.number()]).optional(),
  params: z.unknown().optional(),
})

const initializeParams = z.object({ protocolVersion: z.string() })
const callParams = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
})

function reply(
  id: string | number | null,
  payload: { result: unknown } | { error: { code: number; message: string } },
): McpResult {
  return {
    statusCode: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify({ jsonrpc: '2.0', id, ...payload }),
  }
}

function fail(id: string | number | null, code: number, message: string): McpResult {
  return reply(id, { error: { code, message } })
}

export function parseRpc(
  body: unknown,
): { ok: true; message: RpcMessage } | { ok: false; result: McpResult } {
  if (Array.isArray(body)) {
    return { ok: false, result: fail(null, INVALID_REQUEST, 'Batch requests are not supported.') }
  }
  const parsed = messageSchema.safeParse(body)
  if (!parsed.success) {
    return { ok: false, result: fail(null, INVALID_REQUEST, 'Invalid JSON-RPC request.') }
  }
  const { method, id, params } = parsed.data
  const message: RpcMessage = { method }
  if (id !== undefined) message.id = id
  if (params !== undefined) message.params = params
  return { ok: true, message }
}

function instructions(deps: RpcDeps): string {
  const base = `Create and manage your own ${deps.domain} short links. Every link is checked for safety like in the app.`
  return deps.published
    ? `${base} Limits apply; see https://${deps.domain}/mcp.`
    : `${base} Limits apply.`
}

export async function handleRpc(message: RpcMessage, deps: RpcDeps): Promise<McpResult> {
  if (message.id === undefined) {
    return { statusCode: 202, headers: { 'cache-control': 'no-store' } }
  }
  const id = message.id
  switch (message.method) {
    case 'initialize': {
      const params = initializeParams.safeParse(message.params)
      if (!params.success) return fail(id, INVALID_PARAMS, 'Invalid initialize params.')
      const requested = params.data.protocolVersion
      return reply(id, {
        result: {
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
            ? requested
            : SUPPORTED_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: {
            name: 'aws-shortlinks-analytics',
            title: `${deps.domain} links`,
            version: deps.serverVersion,
          },
          instructions: instructions(deps),
        },
      })
    }
    case 'ping':
      return reply(id, { result: {} })
    case 'tools/list':
      return reply(id, { result: { tools: deps.tools.list() } })
    case 'tools/call': {
      const params = callParams.safeParse(message.params)
      if (!params.success) return fail(id, INVALID_PARAMS, 'Invalid tools/call params.')
      const result = await deps.tools.call(params.data.name, params.data.arguments ?? {})
      if (result === undefined) return fail(id, INVALID_PARAMS, `Unknown tool: ${params.data.name}`)
      return reply(id, { result })
    }
    default:
      return fail(id, METHOD_NOT_FOUND, `Method not found: ${message.method}`)
  }
}
