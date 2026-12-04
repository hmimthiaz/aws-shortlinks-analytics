import { describe, expect, it } from 'vitest'
import {
  SUPPORTED_PROTOCOL_VERSIONS,
  handleRpc,
  parseRpc,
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
  error: { code: number; message: string }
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
    expect(body.result.serverInfo.title).toBe('example.com links')
  })

  it('falls back to the newest supported version', async () => {
    const { body } = await run(init('1999-01-01'))
    expect(body.result.protocolVersion).toBe(SUPPORTED_PROTOCOL_VERSIONS[0])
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
