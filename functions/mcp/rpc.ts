import { z } from 'zod'
import type { McpResult } from './http.js'

export const MODERN_PROTOCOL_VERSIONS: readonly string[] = ['2026-07-28']
const LEGACY_PROTOCOL_VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26']
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  ...MODERN_PROTOCOL_VERSIONS,
  ...LEGACY_PROTOCOL_VERSIONS,
]

export type RpcEra = 'modern' | 'legacy'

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
const HEADER_MISMATCH = -32020
const UNSUPPORTED_PROTOCOL_VERSION = -32022
const VERSION_META_KEY = 'io.modelcontextprotocol/protocolVersion'
const CAPABILITIES_META_KEY = 'io.modelcontextprotocol/clientCapabilities'
const SERVER_INFO_META_KEY = 'io.modelcontextprotocol/serverInfo'
const DISCOVER_TTL_MS = 3_600_000
const MAX_ECHO_LENGTH = 100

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

interface RpcError {
  code: number
  message: string
  data?: unknown
}

function reply(
  id: string | number | null,
  payload: { result: unknown } | { error: RpcError },
  statusCode = 200,
): McpResult {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify({ jsonrpc: '2.0', id, ...payload }),
  }
}

function fail(
  id: string | number | null,
  code: number,
  message: string,
  statusCode = 200,
): McpResult {
  return reply(id, { error: { code, message } }, statusCode)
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

function unsupportedVersion(id: string | number | null, requested: string): McpResult {
  return reply(
    id,
    {
      error: {
        code: UNSUPPORTED_PROTOCOL_VERSION,
        message: 'Unsupported protocol version',
        data: { supported: SUPPORTED_PROTOCOL_VERSIONS, requested },
      },
    },
    400,
  )
}

function shown(value: string): string {
  return value.length <= MAX_ECHO_LENGTH ? `'${value}'` : '(too long to show)'
}

function headerMismatch(
  id: string | number | null,
  header: string,
  headerValue: string | undefined,
  bodyValue: string | undefined,
): McpResult {
  const message =
    headerValue === undefined
      ? `Header mismatch: ${header} header is missing`
      : `Header mismatch: ${header} header value ${shown(headerValue)} does not match body value ${bodyValue === undefined ? '(missing)' : shown(bodyValue)}`
  return fail(id, HEADER_MISMATCH, message, 400)
}

const BASE64_SENTINEL = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/

function decodeHeader(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const encoded = BASE64_SENTINEL.exec(value)?.[1]
  return encoded === undefined ? value : Buffer.from(encoded, 'base64').toString('utf8')
}

function field(source: unknown, key: string): unknown {
  return typeof source === 'object' && source !== null && !Array.isArray(source)
    ? (source as Record<string, unknown>)[key]
    : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function protocolGate(
  headers: Record<string, string | undefined>,
  message: RpcMessage,
): { ok: true; era: RpcEra } | { ok: false; result: McpResult } {
  const id = message.id ?? null
  const headerVersion = headers['mcp-protocol-version']
  const meta = field(message.params, '_meta')
  const metaVersion = field(meta, VERSION_META_KEY)
  const modern =
    metaVersion !== undefined ||
    (headerVersion !== undefined && MODERN_PROTOCOL_VERSIONS.includes(headerVersion))
  if (!modern) {
    if (headerVersion === undefined || LEGACY_PROTOCOL_VERSIONS.includes(headerVersion)) {
      return { ok: true, era: 'legacy' }
    }
    return { ok: false, result: unsupportedVersion(id, headerVersion) }
  }
  const bodyVersion = asString(metaVersion)
  if (bodyVersion === undefined) {
    return {
      ok: false,
      result: fail(
        id,
        INVALID_PARAMS,
        `_meta["${VERSION_META_KEY}"] is required and must be a string.`,
        400,
      ),
    }
  }
  if (!MODERN_PROTOCOL_VERSIONS.includes(bodyVersion)) {
    return { ok: false, result: unsupportedVersion(id, bodyVersion) }
  }
  if (headerVersion === undefined || headerVersion !== bodyVersion) {
    return {
      ok: false,
      result: headerMismatch(id, 'MCP-Protocol-Version', headerVersion, bodyVersion),
    }
  }
  const capabilities = field(meta, CAPABILITIES_META_KEY)
  if (typeof capabilities !== 'object' || capabilities === null || Array.isArray(capabilities)) {
    return {
      ok: false,
      result: fail(
        id,
        INVALID_PARAMS,
        `_meta["${CAPABILITIES_META_KEY}"] is required and must be an object.`,
        400,
      ),
    }
  }
  const method = headers['mcp-method']
  if (method !== message.method) {
    return { ok: false, result: headerMismatch(id, 'Mcp-Method', method, message.method) }
  }
  if (message.method === 'tools/call') {
    const name = decodeHeader(headers['mcp-name'])
    const bodyName = asString(field(message.params, 'name'))
    if (name === undefined || name !== bodyName) {
      return { ok: false, result: headerMismatch(id, 'Mcp-Name', name, bodyName) }
    }
  }
  return { ok: true, era: 'modern' }
}

function serverInfo(deps: RpcDeps) {
  return {
    name: 'aws-shortlinks-analytics',
    title: `${deps.domain} URL shortener`,
    version: deps.serverVersion,
  }
}

function discover(deps: RpcDeps) {
  return {
    resultType: 'complete',
    supportedVersions: SUPPORTED_PROTOCOL_VERSIONS,
    capabilities: { tools: {} },
    _meta: { [SERVER_INFO_META_KEY]: serverInfo(deps) },
    instructions: instructions(deps),
    ttlMs: DISCOVER_TTL_MS,
    cacheScope: 'public',
  }
}

export async function handleRpc(
  message: RpcMessage,
  deps: RpcDeps,
  era: RpcEra = 'legacy',
): Promise<McpResult> {
  if (message.id === undefined) {
    return { statusCode: 202, headers: { 'cache-control': 'no-store' } }
  }
  const id = message.id
  const modern = era === 'modern'
  const complete = (result: object) => (modern ? { resultType: 'complete', ...result } : result)
  const notFound = () =>
    fail(id, METHOD_NOT_FOUND, `Method not found: ${message.method}`, modern ? 404 : 200)
  switch (message.method) {
    case 'server/discover':
      return reply(id, { result: discover(deps) })
    case 'initialize': {
      if (modern) return notFound()
      const params = initializeParams.safeParse(message.params)
      if (!params.success) return fail(id, INVALID_PARAMS, 'Invalid initialize params.')
      const requested = params.data.protocolVersion
      return reply(id, {
        result: {
          protocolVersion: LEGACY_PROTOCOL_VERSIONS.includes(requested)
            ? requested
            : LEGACY_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: serverInfo(deps),
          instructions: instructions(deps),
        },
      })
    }
    case 'ping':
      return reply(id, { result: complete({}) })
    case 'tools/list':
      return reply(id, { result: complete({ tools: deps.tools.list() }) })
    case 'tools/call': {
      const params = callParams.safeParse(message.params)
      if (!params.success) {
        return fail(id, INVALID_PARAMS, 'Invalid tools/call params.', modern ? 400 : 200)
      }
      const result = await deps.tools.call(params.data.name, params.data.arguments ?? {})
      if (result === undefined) {
        return fail(id, INVALID_PARAMS, `Unknown tool: ${params.data.name}`, modern ? 400 : 200)
      }
      return reply(id, { result: complete(result) })
    }
    default:
      return notFound()
  }
}
