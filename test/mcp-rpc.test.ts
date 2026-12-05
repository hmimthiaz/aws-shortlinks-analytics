import { describe, expect, it } from 'vitest'
import {
  MODERN_PROTOCOL_VERSIONS,
  SUPPORTED_PROTOCOL_VERSIONS,
  handleRpc,
  parseRpc,
  protocolGate,
  type RpcDeps,
  type RpcMessage,
  type ToolResult,
  type ToolSet,
} from '../functions/mcp/rpc.js'

interface Body {
  id: string | number | null
  result: {
    protocolVersion: string
    instructions: string
    serverInfo: { title: string }
    tools: unknown[]
    content: { text: string }[]
  }
  error: { code: number; message: string; data: { supported: string[]; requested: string } }
}

function parse(text: unknown): Body {
  return JSON.parse(text as string) as Body
}

const noTools: ToolSet = {
  list: () => [{ name: 'a' }],
  call: () => Promise.resolve(undefined),
}

const okResult: ToolResult = { content: [{ type: 'text', text: 'ok' }] }

function deps(over: Partial<RpcDeps> = {}): RpcDeps {
  return {
    domain: 'example.com',
    published: true,
    serverVersion: '1.2.0',
    tools: noTools,
    ...over,
  }
}

async function run(message: RpcMessage, d: RpcDeps = deps()) {
  const result = await handleRpc(message, d)
  return { result, body: parse(result.body ?? 'null') }
}

function init(version: string): RpcMessage {
  return { method: 'initialize', id: 1, params: { protocolVersion: version } }
}

describe('initialize', () => {
  it('echoes a supported version and titles the server', async () => {
    const { result, body } = await run(init('2025-06-18'))
    expect(result.statusCode).toBe(200)
    expect(result.headers).toEqual({
      'content-type': 'application/json',
      'cache-control': 'no-store',
    })
    expect(body.result.protocolVersion).toBe('2025-06-18')
    expect(body.result.serverInfo.title).toBe('example.com URL shortener')
  })

  it('falls back to the newest supported version', async () => {
    const { body } = await run(init('1999-01-01'))
    expect(body.result.protocolVersion).toBe('2025-11-25')
  })

  it('links the MCP page only when published', async () => {
    const on = await run(init('2025-06-18'))
    expect(on.body.result.instructions).toContain('https://example.com/mcp')
    const off = await run(init('2025-06-18'), deps({ published: false }))
    expect(off.body.result.instructions).not.toContain('https://')
    expect(off.body.result.instructions.endsWith('Limits apply.')).toBe(true)
  })

  it('rejects missing params', async () => {
    const { body } = await run({ method: 'initialize', id: 1 })
    expect(body.error.code).toBe(-32602)
  })
})

describe('parseRpc', () => {
  it('rejects batches', () => {
    const parsed = parseRpc([{ jsonrpc: '2.0', id: 1, method: 'ping' }])
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      const body = parse(parsed.result.body)
      expect(body.error.code).toBe(-32600)
      expect(body.id).toBeNull()
    }
  })

  it('rejects invalid envelopes', () => {
    expect(parseRpc({ jsonrpc: '1.0', method: 'ping' }).ok).toBe(false)
    expect(parseRpc({ jsonrpc: '2.0', method: 5 }).ok).toBe(false)
    expect(parseRpc('x').ok).toBe(false)
  })

  it('accepts a valid message', () => {
    expect(parseRpc({ jsonrpc: '2.0', id: 1, method: 'ping' })).toEqual({
      ok: true,
      message: { method: 'ping', id: 1 },
    })
  })
})

describe('methods', () => {
  it('answers unknown methods with -32601', async () => {
    const { body } = await run({ method: 'resources/list', id: 1 })
    expect(body.error.code).toBe(-32601)
  })

  it('answers ping', async () => {
    const { body } = await run({ method: 'ping', id: 'a' })
    expect(body).toEqual({ jsonrpc: '2.0', id: 'a', result: {} })
  })

  it('lists tools', async () => {
    const { body } = await run({ method: 'tools/list', id: 2 })
    expect(body.result).toEqual({ tools: [{ name: 'a' }] })
  })

  it('calls a tool', async () => {
    const tools = {
      list: () => [],
      call: () => Promise.resolve(okResult),
    }
    const { body } = await run(
      { method: 'tools/call', id: 3, params: { name: 't' } },
      deps({ tools }),
    )
    expect(body.result.content[0]?.text).toBe('ok')
  })

  it('rejects an unknown tool and bad params with -32602', async () => {
    const unknown = await run({ method: 'tools/call', id: 3, params: { name: 'nope' } })
    expect(unknown.body.error).toEqual({ code: -32602, message: 'Unknown tool: nope' })
    const bad = await run({ method: 'tools/call', id: 4, params: {} })
    expect(bad.body.error.code).toBe(-32602)
  })

  it('answers notifications with 202 and no body', async () => {
    const { result } = await run({ method: 'notifications/initialized' })
    expect(result.statusCode).toBe(202)
    expect(result.body).toBeUndefined()
  })
})

const MODERN = '2026-07-28'

it('lists the modern version first', () => {
  expect(MODERN_PROTOCOL_VERSIONS).toEqual([MODERN])
  expect(SUPPORTED_PROTOCOL_VERSIONS[0]).toBe(MODERN)
})

function modernCall(version: string, name: string): RpcMessage {
  return {
    method: 'tools/call',
    id: 7,
    params: {
      name,
      arguments: {},
      _meta: {
        'io.modelcontextprotocol/protocolVersion': version,
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    },
  }
}

const modernHeaders = {
  'mcp-protocol-version': MODERN,
  'mcp-method': 'tools/call',
  'mcp-name': 'list_links',
}

function gateError(headers: Record<string, string | undefined>, message: RpcMessage) {
  const gate = protocolGate(headers, message)
  if (gate.ok) throw new Error('expected the gate to reject')
  expect(gate.result.statusCode).toBe(400)
  expect(gate.result.headers).toEqual({
    'content-type': 'application/json',
    'cache-control': 'no-store',
  })
  return parse(gate.result.body)
}

describe('protocolGate legacy', () => {
  const ping: RpcMessage = { method: 'ping', id: 1 }

  it('accepts no header and a legacy header', () => {
    expect(protocolGate({}, ping)).toEqual({ ok: true, era: 'legacy' })
    expect(protocolGate({ 'mcp-protocol-version': '2025-06-18' }, ping)).toEqual({
      ok: true,
      era: 'legacy',
    })
  })

  it('rejects an unknown header version with -32022', () => {
    const body = gateError({ 'mcp-protocol-version': '1999-01-01' }, ping)
    expect(body.id).toBe(1)
    expect(body.error.code).toBe(-32022)
    expect(body.error.data.supported[0]).toBe('2026-07-28')
    expect(body.error.data.requested).toBe('1999-01-01')
  })
})

describe('protocolGate modern', () => {
  it('accepts matching headers', () => {
    expect(protocolGate(modernHeaders, modernCall(MODERN, 'list_links'))).toEqual({
      ok: true,
      era: 'modern',
    })
  })

  it('decodes a Base64 Mcp-Name', () => {
    const encoded = `=?base64?${Buffer.from('list_links').toString('base64')}?=`
    expect(
      protocolGate({ ...modernHeaders, 'mcp-name': encoded }, modernCall(MODERN, 'list_links')),
    ).toEqual({ ok: true, era: 'modern' })
  })

  it('rejects header mismatches with -32020', () => {
    const version = gateError(
      { ...modernHeaders, 'mcp-protocol-version': '2025-11-25' },
      modernCall(MODERN, 'list_links'),
    )
    expect(version.error.code).toBe(-32020)
    expect(version.error.message).toContain('MCP-Protocol-Version')
    const method = gateError(
      { ...modernHeaders, 'mcp-method': undefined },
      modernCall(MODERN, 'list_links'),
    )
    expect(method.error.code).toBe(-32020)
    expect(method.error.message).toContain('Mcp-Method')
    const name = gateError(
      { ...modernHeaders, 'mcp-name': 'get_link' },
      modernCall(MODERN, 'list_links'),
    )
    expect(name.error.code).toBe(-32020)
    expect(name.error.message).toContain('Mcp-Name')
  })

  it('never echoes long header values', () => {
    const long = 'x'.repeat(101)
    const body = gateError({ ...modernHeaders, 'mcp-name': long }, modernCall(MODERN, 'list_links'))
    expect(body.error.message).not.toContain(long)
  })

  it('rejects an unknown body version with -32022', () => {
    const body = gateError(
      { ...modernHeaders, 'mcp-protocol-version': '2099-01-01' },
      modernCall('2099-01-01', 'list_links'),
    )
    expect(body.id).toBe(7)
    expect(body.error.code).toBe(-32022)
    expect(body.error.data.supported).toEqual(SUPPORTED_PROTOCOL_VERSIONS)
  })
})

describe('handleRpc modern', () => {
  it('reaches the tool and marks the result complete', async () => {
    const tools = { list: () => [], call: () => Promise.resolve(okResult) }
    const result = await handleRpc(modernCall(MODERN, 'list_links'), deps({ tools }), 'modern')
    expect(result.statusCode).toBe(200)
    const body = JSON.parse(result.body ?? 'null') as { result: { resultType: string } }
    expect(body.result.resultType).toBe('complete')
  })

  it('answers server/discover', async () => {
    const result = await handleRpc({ method: 'server/discover', id: 1 }, deps(), 'modern')
    expect(result.statusCode).toBe(200)
    const body = JSON.parse(result.body ?? 'null') as {
      result: {
        resultType: string
        supportedVersions: string[]
        capabilities: unknown
        _meta: Record<string, { title: string }>
        ttlMs: number
      }
    }
    expect(body.result.resultType).toBe('complete')
    expect(body.result.supportedVersions).toEqual(SUPPORTED_PROTOCOL_VERSIONS)
    expect(body.result.capabilities).toEqual({ tools: {} })
    expect(body.result._meta['io.modelcontextprotocol/serverInfo']?.title).toBe(
      'example.com URL shortener',
    )
    expect(body.result.ttlMs).toBe(3_600_000)
  })

  it('answers initialize and unknown methods with 404 -32601', async () => {
    for (const method of ['initialize', 'nope/x']) {
      const result = await handleRpc({ method, id: 1 }, deps(), 'modern')
      expect(result.statusCode).toBe(404)
      expect(parse(result.body).error.code).toBe(-32601)
    }
  })

  it('keeps legacy unknown methods at 200 -32601 and answers discover', async () => {
    const { result, body } = await run({ method: 'nope/x', id: 1 })
    expect(result.statusCode).toBe(200)
    expect(body.error.code).toBe(-32601)
    const discover = await run({ method: 'server/discover', id: 2 })
    expect(discover.result.statusCode).toBe(200)
  })
})

describe('modern invalid params', () => {
  const versionless = (meta?: Record<string, unknown>): RpcMessage => ({
    method: 'tools/call',
    id: 9,
    params: { name: 'list_links', arguments: {}, ...(meta ? { _meta: meta } : {}) },
  })

  it.each([
    ['missing', versionless()],
    ['missing from _meta', versionless({})],
    ['not a string', versionless({ 'io.modelcontextprotocol/protocolVersion': 20260728 })],
  ])('answers 400 -32602 when the body version is %s', (_name, message) => {
    const body = gateError(modernHeaders, message)
    expect(body.id).toBe(9)
    expect(body.error).toEqual({
      code: -32602,
      message: '_meta["io.modelcontextprotocol/protocolVersion"] is required and must be a string.',
    })
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['an array', []],
    ['a string', 'all'],
  ])('answers 400 -32602 when the client capabilities are %s', (_name, capabilities) => {
    const meta: Record<string, unknown> = { 'io.modelcontextprotocol/protocolVersion': MODERN }
    if (capabilities !== undefined)
      meta['io.modelcontextprotocol/clientCapabilities'] = capabilities
    const body = gateError(modernHeaders, versionless(meta))
    expect(body.id).toBe(9)
    expect(body.error).toEqual({
      code: -32602,
      message:
        '_meta["io.modelcontextprotocol/clientCapabilities"] is required and must be an object.',
    })
  })

  it('answers an unknown tool with 400 in the modern era and 200 in the legacy era', async () => {
    const message = modernCall(MODERN, 'nope')
    const modern = await handleRpc(message, deps(), 'modern')
    expect(modern.statusCode).toBe(400)
    expect(parse(modern.body).error).toEqual({ code: -32602, message: 'Unknown tool: nope' })
    const legacy = await handleRpc(message, deps(), 'legacy')
    expect(legacy.statusCode).toBe(200)
    expect(parse(legacy.body).error).toEqual({ code: -32602, message: 'Unknown tool: nope' })
  })

  it('answers malformed modern tools/call params with 400 -32602', async () => {
    const message: RpcMessage = {
      method: 'tools/call',
      id: 4,
      params: { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } },
    }
    const result = await handleRpc(message, deps(), 'modern')
    expect(result.statusCode).toBe(400)
    expect(parse(result.body).error.code).toBe(-32602)
  })

  it('keeps malformed legacy params at 200 -32602', async () => {
    const call = await handleRpc({ method: 'tools/call', id: 4, params: {} }, deps(), 'legacy')
    expect(call.statusCode).toBe(200)
    expect(parse(call.body).error.code).toBe(-32602)
    const init = await handleRpc({ method: 'initialize', id: 5, params: {} }, deps(), 'legacy')
    expect(init.statusCode).toBe(200)
    expect(parse(init.body).error.code).toBe(-32602)
  })
})
