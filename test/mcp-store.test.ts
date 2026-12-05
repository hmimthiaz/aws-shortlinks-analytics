import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import { mcpSiteFromSettings } from '../functions/mcp/context.js'
import { authorize } from '../functions/mcp/authorize.js'
import type { McpSite } from '../functions/mcp/context.js'
import { BusyError } from '../functions/mcp/limits.js'
import {
  dynamoMcpStore,
  type ClientDoc,
  type McpStore,
  type RegisteredClient,
} from '../functions/mcp/mcp-store.js'
import type { PendingRequest } from '../src/shared/mcp-oauth.js'
import type { DocCommand, DocOutput, DocSend } from '../functions/app/dynamo.js'
import type { RuntimeSettings } from '../src/shared/settings.js'

const NOW = Date.parse('2026-12-05T10:00:00Z')
const DCR = `dcr_${'a'.repeat(22)}`

interface Input {
  Item?: Record<string, unknown>
  ConditionExpression?: string
  ExpressionAttributeNames?: Record<string, string>
  ExpressionAttributeValues?: Record<string, unknown>
  ConsistentRead?: boolean
}

function fake(out: DocOutput = {}) {
  const inputs: Input[] = []
  const send = vi.fn((command: DocCommand) => {
    inputs.push(command.input as Input)
    return Promise.resolve(out)
  })
  return { send: send as unknown as DocSend, inputs }
}

describe('mcp store', () => {
  it('puts a pending request with a ttl and a not-exists condition', async () => {
    const { send, inputs } = fake()
    await dynamoMcpStore('t', send).putPending({
      requestId: 'r'.repeat(22),
      clientId: 'c',
      clientName: 'n',
      clientDomain: 'd',
      redirectUri: 'https://x/cb',
      codeChallenge: 'ch',
      resource: 'https://x/mcp',
      expiresAt: NOW + 600_000,
    })
    expect(inputs[0]?.Item?.pk).toBe('PENDING#' + 'r'.repeat(22))
    expect(inputs[0]?.Item?.ttl).toBe(Math.ceil((NOW + 600_000) / 1000))
    expect(inputs[0]?.ConditionExpression).toBe('attribute_not_exists(pk)')
  })

  it('puts a client that lives 30 days', async () => {
    const { send, inputs } = fake()
    await dynamoMcpStore('t', send).putClient(
      { clientId: 'c', clientName: 'n', redirectUris: ['https://x/cb'], createdAt: 'then' },
      NOW,
    )
    expect(inputs[0]?.Item?.expiresAt).toBe(NOW + 30 * 86_400_000)
    expect(inputs[0]?.Item?.ttl).toBe(NOW / 1000 + 30 * 86_400)
  })

  it('treats an expired client as missing and reads consistently', async () => {
    const row: Omit<RegisteredClient, 'expiresAt'> = {
      clientId: 'c',
      clientName: 'n',
      redirectUris: [],
      createdAt: 't',
    }
    const old = fake({ Item: { ...row, expiresAt: NOW } })
    expect(await dynamoMcpStore('t', old.send).getClient('c', NOW)).toBeUndefined()
    expect(old.inputs[0]?.ConsistentRead).toBe(true)
    const live = fake({ Item: { ...row, expiresAt: NOW + 1 } })
    expect((await dynamoMcpStore('t', live.send).getClient('c', NOW))?.clientId).toBe('c')
  })

  it('renews only a live registration', async () => {
    const { send, inputs } = fake()
    await dynamoMcpStore('t', send).touchClient('c', NOW)
    expect(inputs[0]?.ConditionExpression).toBe('attribute_exists(pk) AND #exp > :now')
    expect(inputs[0]?.ExpressionAttributeValues?.[':now']).toBe(NOW)
    expect(inputs[0]?.ExpressionAttributeValues?.[':ttl']).toBe(NOW / 1000 + 30 * 86_400)
  })

  it('ignores a failed touch condition', async () => {
    const send = vi.fn(() =>
      Promise.reject(new ConditionalCheckFailedException({ message: 'x', $metadata: {} })),
    ) as unknown as DocSend
    await expect(dynamoMcpStore('t', send).touchClient('c', NOW)).resolves.toBeUndefined()
  })

  it('treats an expired metadata document as missing', async () => {
    const row: ClientDoc = { clientId: 'c', clientName: 'n', redirectUris: ['u'] }
    const old = fake({ Item: { ...row, expiresAt: NOW } })
    expect(await dynamoMcpStore('t', old.send).getClientDoc('h', NOW)).toBeUndefined()
    const live = fake({ Item: { ...row, expiresAt: NOW + 1 } })
    expect(await dynamoMcpStore('t', live.send).getClientDoc('h', NOW)).toEqual(row)
  })

  it('caches a metadata document for 24 hours', async () => {
    const { send, inputs } = fake()
    await dynamoMcpStore('t', send).putClientDoc(
      'h',
      { clientId: 'c', clientName: 'n', redirectUris: [] },
      NOW,
    )
    expect(inputs[0]?.Item?.expiresAt).toBe(NOW + 86_400_000)
    expect(inputs[0]?.Item?.ttl).toBe(NOW / 1000 + 86_400)
  })
})

describe('mcpSiteFromSettings', () => {
  const base = {
    domain: 'example.com',
    timeZone: 'Asia/Dubai',
    appOrigin: 'https://app.example.com',
    limits: {},
  } as unknown as RuntimeSettings

  it('throws when mcp is missing', () => {
    expect(() => mcpSiteFromSettings(base)).toThrow('MCP is not enabled in SETTINGS')
  })

  it('carries published through', () => {
    for (const published of [false, true]) {
      const site = mcpSiteFromSettings({
        ...base,
        mcp: { host: 'mcp.example.com', callsPerDay: 5, paused: false, published },
      })
      expect(site.published).toBe(published)
      expect(site.mcpHost).toBe('mcp.example.com')
    }
  })
})

function hasUndefined(value: unknown): boolean {
  if (value === undefined) return true
  if (Array.isArray(value)) return value.some(hasUndefined)
  if (typeof value === 'object' && value !== null) return Object.values(value).some(hasUndefined)
  return false
}

// Throws like lib-dynamodb's marshaller without removeUndefinedValues.
function strictSend(out: DocOutput = {}): { send: DocSend; inputs: Input[] } {
  const inputs: Input[] = []
  const send = (command: DocCommand) => {
    const input = command.input as Input
    if (hasUndefined([input.Item ?? {}, input.ExpressionAttributeValues ?? {}])) {
      return Promise.reject(new Error('Pass options.removeUndefinedValues=true'))
    }
    inputs.push(input)
    return Promise.resolve(out)
  }
  return { send, inputs }
}

describe('mcp store writes no undefined values', () => {
  it('keeps every item free of undefined', async () => {
    const { send, inputs } = strictSend()
    const store = dynamoMcpStore('t', send)
    await store.putPending({
      requestId: 'r',
      clientId: 'c',
      clientName: 'n',
      clientDomain: 'd',
      redirectUri: 'https://x/cb',
      codeChallenge: 'ch',
      resource: 'https://x/mcp',
      expiresAt: NOW + 1,
    })
    await store.putClient({ clientId: 'c', clientName: 'n', redirectUris: [], createdAt: 't' }, NOW)
    await store.touchClient('c', NOW)
    await store.putClientDoc('h', { clientId: 'c', clientName: 'n', redirectUris: [] }, NOW)
    expect(inputs).toHaveLength(4)
  })

  it('stores a sign-in request that has no state', async () => {
    const { send, inputs } = strictSend({
      Item: {
        clientId: DCR,
        clientName: 'A',
        redirectUris: ['https://a.example/cb'],
        expiresAt: NOW + 1,
      },
    })
    const result = await authorize(
      {
        response_type: 'code',
        client_id: DCR,
        redirect_uri: 'https://a.example/cb',
        code_challenge: 'b'.repeat(43),
        code_challenge_method: 'S256',
      },
      {
        site: { mcpHost: 'mcp.example.com', appOrigin: 'https://app.example.com' } as McpSite,
        store: dynamoMcpStore('t', send),
        caps: { site: () => Promise.resolve({ ok: true }) },
        fetchClientDoc: () => Promise.reject(new Error('unused')),
        now: () => NOW,
      },
    )
    expect(result.statusCode).toBe(302)
    const pending = inputs.find((input) => input.ConditionExpression === 'attribute_not_exists(pk)')
    expect(pending?.Item).not.toHaveProperty('state')
  })
})

describe('mcp store under throttling', () => {
  const throttled = () => {
    const error = new Error('slow down')
    error.name = 'ProvisionedThroughputExceededException'
    return vi.fn(() => Promise.reject(error)) as unknown as DocSend
  }

  it.each([
    ['putPending', (s: McpStore) => s.putPending({} as PendingRequest)],
    ['putClient', (s: McpStore) => s.putClient({} as RegisteredClient, NOW)],
    ['getClient', (s: McpStore) => s.getClient('c', NOW)],
    ['touchClient', (s: McpStore) => s.touchClient('c', NOW)],
    ['getClientDoc', (s: McpStore) => s.getClientDoc('h', NOW)],
    ['putClientDoc', (s: McpStore) => s.putClientDoc('h', {} as ClientDoc, NOW)],
  ])('%s throws BusyError', async (_name, run) => {
    await expect(run(dynamoMcpStore('t', throttled()))).rejects.toBeInstanceOf(BusyError)
  })
})
