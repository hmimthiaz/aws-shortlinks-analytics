import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DocCommand, DocOutput, DocSend } from '../functions/app/dynamo.js'
import { createLinkActions } from '../functions/app/link-actions.js'
import type { LinkView } from '../functions/app/link-store.js'
import type { MemberItem } from '../functions/app/member-store.js'
import { createGrantCheck } from '../functions/mcp/actor.js'
import type { McpSite } from '../functions/mcp/context.js'
import { createCallCounters, Memo, WindowLimiter } from '../functions/mcp/limits.js'
import { mcpEndpoint } from '../functions/mcp/mcp-endpoint.js'
import { memberPseudonym, signAccessToken } from '../functions/mcp/tokens.js'
import type { GrantItem } from '../src/shared/mcp-oauth.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { testBlockedCodes } from './helpers/blocked-codes.js'

const config = loadConfig('test/fixtures/deploy.json')
const settings = settingsFromConfig(config, { app: `app.${config.domain}` })
const NOW = Date.parse('2026-12-05T10:10:00Z')
const KEY = 'test-token-key-0123456789'
const AUDIENCE = 'https://mcp.example.com/mcp'
const ADMIN_SUB = '1234567890'
const ADMIN_GRANT = 'A'.repeat(22)
const OTHER_GRANT = 'B'.repeat(22)
const WWW_AUTHENTICATE =
  'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"'

const site: McpSite = {
  domain: 'example.com',
  mcpHost: 'mcp.example.com',
  appOrigin: 'https://app.example.com',
  timeZone: 'Asia/Dubai',
  limits: config.limits,
  callsPerDay: 20_000,
  published: true,
}

const MEMBER_LINK: LinkView = {
  code: 'k7f2qax',
  status: 'active',
  createdAt: '2026-12-01T00:00:00.000Z',
  destination: 'https://example.org/',
  ownerId: '42',
}
const ADMIN_LINK: LinkView = {
  ...MEMBER_LINK,
  code: 'own1234',
  ownerId: ADMIN_SUB,
  destinationEditedAt: new Date(NOW - 60 * 60 * 1000).toISOString(),
}
const LOCKED_LINK: LinkView = {
  ...MEMBER_LINK,
  code: 'lock123',
  ownerId: ADMIN_SUB,
  status: 'disabled',
  adminDisabled: true,
}
const STORED = [MEMBER_LINK, ADMIN_LINK, LOCKED_LINK]

const grantItem = (grantId: string): GrantItem =>
  ({
    grantId,
    googleSub: ADMIN_SUB,
    createdAt: '2026-06-01T00:00:00.000Z',
    expiresAt: NOW + 1e9,
    refreshHash: 'h',
    refreshGen: 0,
  }) as GrantItem

const memberItem = {
  googleSub: ADMIN_SUB,
  email: 'ops@example.com',
  emailNorm: 'ops@example.com',
  status: 'active',
  joinedAt: '2026-01-01T00:00:00.000Z',
} as MemberItem

const conflict = () => new ConditionalCheckFailedException({ message: 'failed', $metadata: {} })
type Step = 'ok' | 'conflict' | { Item: Record<string, unknown> }

function setup(options: { steps?: Step[]; revoked?: boolean } = {}) {
  const steps = [...(options.steps ?? [])]
  const now = () => NOW
  const commands: DocCommand[] = []
  const send: DocSend = vi.fn((command: DocCommand): Promise<DocOutput> => {
    commands.push(command)
    const step = steps.shift() ?? 'ok'
    if (step === 'conflict') return Promise.reject(conflict())
    if (step === 'ok') return Promise.resolve({})
    return Promise.resolve(step)
  })
  const counters = createCallCounters({
    tableName: 'Mcp',
    send,
    site,
    now,
    notify: vi.fn(async () => {}),
    memo: new Memo(now),
  })
  const blocked = vi.spyOn(counters, 'blocked')
  const count = vi.spyOn(counters, 'count')

  const grants = {
    get: vi.fn((grantId: string) =>
      Promise.resolve(
        options.revoked || ![ADMIN_GRANT, OTHER_GRANT].includes(grantId)
          ? undefined
          : grantItem(grantId),
      ),
    ),
  }
  const members = {
    get: vi.fn(() => Promise.resolve(memberItem)),
    getBlock: vi.fn(() => Promise.resolve(undefined)),
  }
  const grantCheck = vi.fn(createGrantCheck({ grants, members, now }))

  const links = {
    create: vi.fn(),
    get: vi.fn((code: string) => Promise.resolve(STORED.find((link) => link.code === code))),
    ownerLinks: vi.fn().mockResolvedValue({ links: [ADMIN_LINK] }),
    ownerCounts: vi.fn(),
    allLinks: vi.fn(),
    update: vi.fn(),
    clearSafety: vi.fn(),
    softDelete: vi.fn(),
    restore: vi.fn(),
    markRemovedByAdmin: vi.fn(),
  }
  const readDays = vi.fn().mockResolvedValue([])
  const quota = {
    reserveLink: vi.fn().mockResolvedValue({ ok: false }),
    releaseLink: vi.fn(),
  }
  const actions = createLinkActions({
    links,
    quota,
    readDays,
    checkLink: vi.fn(),
    blocklist: { list: vi.fn().mockResolvedValue([]) } as never,
    blockedCodes: testBlockedCodes,
    settings,
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now,
  })

  const onRefused = vi.fn()
  const deps = {
    site,
    loadTokenKey: vi.fn(() => Promise.resolve(KEY)),
    now,
    grantCheck,
    nonCall: new WindowLimiter(30, 60_000, now),
    counters,
    toolDeps: { actions, domain: 'example.com', timeZone: 'Asia/Dubai', now },
    serverVersion: '1.2.0',
    onRefused,
  }
  const run = (event: APIGatewayProxyEventV2) => mcpEndpoint(event, deps)
  return {
    run,
    send,
    commands,
    blocked,
    count,
    grants,
    members,
    grantCheck,
    links,
    readDays,
    quota,
  }
}

function token(overrides: { grantId?: string; aud?: string } = {}): string {
  return signAccessToken(
    {
      iss: `https://${site.mcpHost}`,
      sub: memberPseudonym(KEY, ADMIN_SUB),
      aud: overrides.aud ?? AUDIENCE,
      exp: NOW / 1000 + 600,
      iat: NOW / 1000,
      jti: 'J'.repeat(22),
      client_id: `dcr_${'c'.repeat(22)}`,
      grant_id: overrides.grantId ?? ADMIN_GRANT,
    },
    KEY,
  )
}

let nextId = 1

function rpc(method: string, params?: unknown) {
  return { jsonrpc: '2.0', id: nextId++, method, ...(params === undefined ? {} : { params }) }
}

function event(
  options: {
    method?: string
    headers?: Record<string, string>
    body?: unknown
    rawBody?: string
    auth?: string | null
  } = {},
): APIGatewayProxyEventV2 {
  const auth = options.auth === undefined ? `Bearer ${token()}` : options.auth
  return {
    requestContext: { http: { method: options.method ?? 'POST' } },
    headers: {
      'content-type': 'application/json',
      ...(auth === null ? {} : { authorization: auth }),
      ...options.headers,
    },
    body: options.rawBody ?? JSON.stringify(options.body ?? rpc('tools/list')),
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2
}

const call = (name: string, args: Record<string, unknown>) =>
  event({ body: rpc('tools/call', { name, arguments: args }) })

function parse(result: { body?: string }) {
  return JSON.parse(result.body ?? '{}') as {
    result?: { content: { text: string }[]; isError?: boolean; resultType?: string }
    error?: { code: number; message: string }
  }
}

describe('mcpEndpoint transport and token', () => {
  it('answers GET with 405', async () => {
    const t = setup()
    const result = await t.run(event({ method: 'GET' }))
    expect(result.statusCode).toBe(405)
    expect(result.headers?.allow).toBe('POST')
  })

  it('refuses a missing token with the resource metadata pointer', async () => {
    const t = setup()
    const result = await t.run(event({ auth: null }))
    expect(result.statusCode).toBe(401)
    expect(JSON.parse(result.body ?? '')).toEqual({ error: 'invalid_token' })
    expect(result.headers?.['www-authenticate']).toBe(WWW_AUTHENTICATE)
  })

  it('refuses a token for another audience without touching anything else', async () => {
    const t = setup()
    const result = await t.run(
      event({ auth: `Bearer ${token({ aud: 'https://mcp.example.com/other' })}` }),
    )
    expect(result.statusCode).toBe(401)
    expect(t.grantCheck).not.toHaveBeenCalled()
    expect(t.grants.get).not.toHaveBeenCalled()
    expect(t.blocked).not.toHaveBeenCalled()
    expect(t.count).not.toHaveBeenCalled()
    expect(t.send).not.toHaveBeenCalled()
    expect(t.links.get).not.toHaveBeenCalled()
  })

  it('refuses a foreign Origin before the token, and lets its own Origin through', async () => {
    const t = setup()
    const evil = await t.run(event({ auth: null, headers: { origin: 'https://evil.example' } }))
    expect(evil.statusCode).toBe(403)
    expect(JSON.parse(evil.body ?? '')).toEqual({ error: 'forbidden_origin' })
    const own = await t.run(event({ headers: { origin: 'https://mcp.example.com' } }))
    expect(own.statusCode).toBe(200)
  })

  it('refuses an unknown protocol version', async () => {
    const t = setup()
    const result = await t.run(event({ headers: { 'mcp-protocol-version': '1999-01-01' } }))
    expect(result.statusCode).toBe(400)
    expect(parse(result).error?.code).toBe(-32022)
  })

  it('refuses a body over 8,192 bytes without counting', async () => {
    const t = setup()
    const body = rpc('tools/call', {
      name: 'create_link',
      arguments: { destination: `https://example.org/${'a'.repeat(9_000)}` },
    })
    const result = await t.run(event({ body }))
    expect(result.statusCode).toBe(400)
    expect(parse(result).error?.code).toBe(-32700)
    expect(t.count).not.toHaveBeenCalled()
    expect(t.send).not.toHaveBeenCalled()
  })

  it('runs a modern tools/call and marks the result complete', async () => {
    const t = setup()
    const body = rpc('tools/call', {
      name: 'get_link',
      arguments: { code: 'own1234' },
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    })
    const result = await t.run(
      event({
        body,
        headers: {
          'mcp-protocol-version': '2026-07-28',
          'mcp-method': 'tools/call',
          'mcp-name': 'get_link',
        },
      }),
    )
    expect(result.statusCode).toBe(200)
    expect(parse(result).result?.resultType).toBe('complete')
    expect(parse(result).result?.isError).toBeUndefined()
    expect(t.links.get).toHaveBeenCalledWith('own1234')
  })
})

describe('mcpEndpoint limits and grant', () => {
  it('refuses the 31st non-call request in a minute for one grant only', async () => {
    const t = setup()
    for (let i = 0; i < 30; i++) expect((await t.run(event())).statusCode).toBe(200)
    const refused = await t.run(event())
    expect(refused.statusCode).toBe(429)
    expect(parse(refused).error).toEqual({
      code: -32000,
      message: 'Too many requests for this connection. Try again in a minute.',
    })
    const other = await t.run(event({ auth: `Bearer ${token({ grantId: OTHER_GRANT })}` }))
    expect(other.statusCode).toBe(200)
  })

  it('refuses a blocked tools/call before the grant check', async () => {
    const t = setup({ steps: ['conflict', { Item: { calls: 200 } }] })
    const first = await t.run(call('list_links', {}))
    expect(parse(first).result?.isError).toBe(true)
    t.grantCheck.mockClear()
    const result = await t.run(call('list_links', {}))
    expect(result.statusCode).toBe(200)
    expect(parse(result).result?.isError).toBe(true)
    expect(parse(result).result?.content[0]?.text).toMatch(/200 MCP calls a day/)
    expect(t.grantCheck).not.toHaveBeenCalled()
  })

  it('refuses a revoked grant without counting', async () => {
    const t = setup({ revoked: true })
    const result = await t.run(call('list_links', {}))
    expect(result.statusCode).toBe(401)
    expect(result.headers?.['www-authenticate']).toBe(WWW_AUTHENTICATE)
    expect(t.count).not.toHaveBeenCalled()
  })

  it.each<[string, Step[], string, Record<string, unknown>]>([
    ['hour', ['conflict', { Item: { calls: 50, h14: 100 } }], 'list_links', {}],
    ['day', ['conflict', { Item: { calls: 200 } }], 'list_links', {}],
    [
      'stats',
      ['conflict', { Item: { calls: 50, h14: 10, stats: 50 } }],
      'link_stats',
      { code: 'own1234' },
    ],
    ['site', ['ok', 'conflict', 'ok'], 'list_links', {}],
  ])('keeps refusing the %s cap without writes', async (_cap, steps, name, args) => {
    const t = setup({ steps })
    const first = await t.run(call(name, args))
    expect(parse(first).result?.isError).toBe(true)
    const sent = t.commands.length
    const second = await t.run(call(name, args))
    expect(parse(second).result).toEqual(parse(first).result)
    expect(t.commands.length).toBe(sent)
  })

  it('keeps refusing the minute cap without writes', async () => {
    const t = setup()
    for (let i = 0; i < 20; i++) {
      expect(parse(await t.run(call('list_links', {}))).result?.isError).toBeUndefined()
    }
    const first = await t.run(call('list_links', {}))
    expect(parse(first).result?.content[0]?.text).toMatch(/20 MCP calls a minute/)
    const sent = t.commands.length
    const second = await t.run(call('list_links', {}))
    expect(parse(second).result).toEqual(parse(first).result)
    expect(t.commands.length).toBe(sent)
  })

  it("refuses a member's minute cap on another connection from memory alone", async () => {
    const t = setup()
    for (let i = 0; i < 20; i++) {
      expect(parse(await t.run(call('list_links', {}))).result?.isError).toBeUndefined()
    }
    expect(t.count).toHaveBeenLastCalledWith(memberPseudonym(KEY, ADMIN_SUB), ADMIN_SUB, false)
    const first = await t.run(call('list_links', {}))
    expect(parse(first).result?.content[0]?.text).toMatch(/20 MCP calls a minute/)
    const sent = t.commands.length
    t.grantCheck.mockClear()
    t.grants.get.mockClear()
    const other = await t.run(
      event({
        auth: `Bearer ${token({ grantId: OTHER_GRANT })}`,
        body: rpc('tools/call', { name: 'list_links', arguments: {} }),
      }),
    )
    expect(parse(other).result).toEqual(parse(first).result)
    expect(t.blocked).toHaveBeenLastCalledWith(memberPseudonym(KEY, ADMIN_SUB), false)
    expect(t.grantCheck).not.toHaveBeenCalled()
    expect(t.grants.get).not.toHaveBeenCalled()
    expect(t.commands.length).toBe(sent)
  })
})

describe('mcpEndpoint signed-token isolation', () => {
  it('shows and changes nothing of member 42 for the admin', async () => {
    const t = setup()
    const names = [
      'get_link',
      'update_link',
      'delete_link',
      'restore_link',
      'link_stats',
      'get_link_qr',
    ]
    for (const name of names) {
      const args: Record<string, unknown> =
        name === 'update_link' ? { code: 'k7f2qax', disabled: true } : { code: 'k7f2qax' }
      const result = await t.run(call(name, args))
      expect(result.statusCode).toBe(200)
      expect(parse(result).result?.content[0]?.text).toBe('No link with that code.')
      expect(result.body).not.toContain('<svg')
    }
    expect(t.links.create).not.toHaveBeenCalled()
    expect(t.links.update).not.toHaveBeenCalled()
    expect(t.links.clearSafety).not.toHaveBeenCalled()
    expect(t.links.softDelete).not.toHaveBeenCalled()
    expect(t.links.restore).not.toHaveBeenCalled()
    expect(t.readDays).not.toHaveBeenCalled()
  })

  it('holds the admin to member limits', async () => {
    const t = setup()
    await t.run(call('create_link', { destination: 'https://example.org/a' }))
    expect(t.quota.reserveLink).toHaveBeenCalledWith(ADMIN_SUB, NOW)

    const locked = await t.run(call('update_link', { code: 'lock123', disabled: false }))
    expect(parse(locked).result?.content[0]?.text).toMatch(/^This link was disabled by /)

    const cooldown = await t.run(
      call('update_link', { code: 'own1234', destination: 'https://example.org/new' }),
    )
    expect(parse(cooldown).result?.content[0]?.text).toMatch(
      /^You can change this destination again after /,
    )

    t.quota.reserveLink.mockClear()
    const custom = await t.run(
      call('create_link', { destination: 'https://example.org/a', code: 'paypal' }),
    )
    expect(parse(custom).result?.content[0]?.text).toBe("This code isn't available.")
    expect(t.quota.reserveLink).not.toHaveBeenCalled()
    expect(t.links.update).not.toHaveBeenCalled()
  })
})
