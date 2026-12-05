import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { Actor } from '../functions/app/actor.js'
import { createApi, type ApiRequest } from '../functions/app/api.js'
import type { DocCommand, DocOutput } from '../functions/app/dynamo.js'
import type { IdClaims } from '../functions/app/id-token.js'
import type { MemberItem } from '../functions/app/member-store.js'
import { disabledMailer } from './helpers/mailer.js'
import type { GrantItem, PendingRequest } from '../src/shared/mcp-oauth.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { grantKey } from '../src/shared/table-keys.js'

const NOW = Date.parse('2026-12-05T10:00:00.000Z')
const ID = 'abcdefghijklmnopqrstuv'
const PATH = `/api/connect/${ID}`
const config = loadConfig('test/fixtures/deploy-mcp.json')
const settings = settingsFromConfig(config, { app: `app.${config.domain}` })
const SUB = '555'
const FENCE = '2026-11-20T00:00:00.000Z'

const claims: IdClaims = {
  sub: 'sub-2',
  email: 'Me@x.test',
  emailVerified: true,
  googleSub: SUB,
  hd: null,
}

function member(over: Partial<MemberItem> = {}): MemberItem {
  return {
    googleSub: SUB,
    email: 'Me@x.test',
    emailNorm: 'me@x.test',
    status: 'active',
    joinedAt: '2026-11-01T00:00:00.000Z',
    via: 'invite',
    addr: 'dig',
    ...over,
  }
}

function actor(over: Partial<Actor> = {}): Actor {
  return {
    claims,
    googleSub: SUB,
    emailNorm: 'me@x.test',
    isAdmin: false,
    state: 'member',
    member: member(),
    ...over,
  }
}

const pending: PendingRequest = {
  requestId: ID,
  clientId: 'client-new',
  clientName: 'Agent',
  clientDomain: 'agent.example.org',
  redirectUri: 'https://app.example.org/cb',
  codeChallenge: 'challenge',
  state: 's1',
  resource: 'https://mcp.example.com/mcp',
  expiresAt: NOW + 60_000,
}

function grant(grantId: string, over: Partial<GrantItem> = {}) {
  return {
    ...grantKey(grantId),
    grantId,
    googleSub: SUB,
    clientId: `client-${grantId}`,
    clientName: 'Old',
    clientDomain: 'old.example.org',
    slot: 0,
    createdAt: '2026-11-15T00:00:00.000Z',
    refreshGen: 1,
    expiresAt: NOW + 1_000_000,
    ...over,
  }
}

const unprocessed = (grantId: string): Record<string, unknown> => ({ ...grantKey(grantId) })

const slot = (n: number, grantId: string, clientId = `client-${grantId}`) => ({
  pk: `MEMBER#${SUB}`,
  sk: `MCPSLOT#${String(n).padStart(2, '0')}`,
  grantId,
  clientId,
})

function cancelled(codes: (string | undefined)[]) {
  return new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code) => (Code === undefined ? {} : { Code })),
  })
}

// Reasons with one code at `index`, 'None' elsewhere, for an 8-item transaction.
const reasonAt = (index: number, code = 'ConditionalCheckFailed') =>
  cancelled(Array.from({ length: 8 }, (_, i) => (i === index ? code : 'None')))

interface Scenario {
  pending?: PendingRequest | undefined
  storeMember?: MemberItem | undefined
  members?: (MemberItem | undefined)[]
  slots?: Record<string, unknown>[][]
  grants?: Record<string, unknown>[]
  batches?: DocOutput[]
  transactions?: (Error | undefined)[]
  mcp?: boolean
  published?: boolean
  revoked?: boolean
}

function setup(scenario: Scenario = {}) {
  const has = (key: keyof Scenario) => Object.hasOwn(scenario, key)
  const pendingItem = has('pending') ? scenario.pending : pending
  const storeMember = has('storeMember') ? scenario.storeMember : member()
  const memberAnswers = [...(scenario.members ?? [])]
  const slotAnswers = [...(scenario.slots ?? [[]])]
  const batches = [...(scenario.batches ?? [])]
  const transactions = [...(scenario.transactions ?? [])]
  const grants = scenario.grants ?? []
  const members = {
    get: vi.fn(() =>
      Promise.resolve(memberAnswers.length > 0 ? memberAnswers.shift() : storeMember),
    ),
  }
  const send = vi.fn((command: DocCommand): Promise<DocOutput> => {
    if (command instanceof GetCommand) {
      return Promise.resolve(pendingItem ? { Item: { ...pendingItem } } : {})
    }
    if (command instanceof QueryCommand) {
      const items = slotAnswers.length > 1 ? slotAnswers.shift() : slotAnswers[0]
      return Promise.resolve({ Items: items ?? [] })
    }
    if (command instanceof BatchGetCommand) {
      const scripted = batches.shift()
      if (scripted) return Promise.resolve(scripted)
      const keys = command.input.RequestItems?.data?.Keys ?? []
      const pks = new Set<unknown>(keys.map((key): unknown => key.pk))
      return Promise.resolve({ Responses: { data: grants.filter((g) => pks.has(g.pk)) } })
    }
    if (command instanceof TransactWriteCommand) {
      const outcome = transactions.shift()
      return outcome ? Promise.reject(outcome) : Promise.resolve({})
    }
    return Promise.resolve({})
  })
  const grantStore = {
    listForMember: vi.fn(() => Promise.resolve([{ grantId: 'G' }])),
    revoke: vi.fn(() => Promise.resolve(scenario.revoked ?? true)),
  }
  const api = createApi({
    links: {} as never,
    quota: {} as never,
    readDays: vi.fn(),
    checkLink: vi.fn(),
    blocklist: {} as never,
    startJob: vi.fn(),
    requests: {} as never,
    messages: {} as never,
    invites: { counts: vi.fn(() => Promise.resolve({ pending: 0, available: 0 })) } as never,
    members: members as never,
    tableName: 'data',
    send,
    mcpTableName: 'mcp',
    grants: grantStore as never,
    mailer: disabledMailer(),
    loadAddressKey: () => Promise.resolve('k'),
    admin: { email: 'ops@example.com', googleSub: '1' },
    settings:
      scenario.mcp === false
        ? { ...settings, mcp: undefined }
        : { ...settings, mcp: { ...settings.mcp!, published: scenario.published ?? false } },
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now: () => NOW,
  })
  const call = (method: string, extra: Partial<Pick<ApiRequest, 'body' | 'actor' | 'path'>> = {}) =>
    api({ method, path: PATH, query: {}, body: undefined, claims, actor: actor(), ...extra })
  const commands = () => send.mock.calls.map(([command]) => command)
  const transacts = () =>
    commands().filter((c): c is TransactWriteCommand => c instanceof TransactWriteCommand)
  const items = (n = 0) => transacts()[n]?.input.TransactItems ?? []
  return { api, send, members, grantStore, call, commands, transacts, items }
}

const parse = (result: { body?: string }) =>
  JSON.parse(result.body ?? '') as Record<string, unknown>
const approve = { body: { approve: true } }

describe('GET /api/connect/<id>', () => {
  it('shows what is asking for a live pending request', async () => {
    const { call } = setup()
    const res = await call('GET')
    expect(res.statusCode).toBe(200)
    expect(parse(res)).toEqual({
      clientName: 'Agent',
      clientDomain: 'agent.example.org',
      redirectHost: 'app.example.org',
      domain: settings.domain,
      email: 'Me@x.test',
      connectionsPerMember: settings.limits.mcpConnectionsPerMember,
    })
  })

  it('answers 404 for an unknown, expired or malformed id', async () => {
    expect((await setup({ pending: undefined }).call('GET')).statusCode).toBe(404)
    const expired = setup({ pending: { ...pending, expiresAt: NOW } })
    expect(parse(await expired.call('GET')).error).toBe('request_not_found')
    const bad = await setup().call('GET', { path: '/api/connect/short' })
    expect([bad.statusCode, parse(bad).error]).toEqual([404, 'request_not_found'])
  })

  it('is not there when MCP is off', async () => {
    const res = await setup({ mcp: false }).call('GET')
    expect(res.statusCode).toBe(404)
  })
})

describe('POST /api/connect/<id>', () => {
  it('approves into the first slot with one transaction', async () => {
    const { call, items, commands } = setup()
    const res = await call('POST', approve)
    expect(res.statusCode).toBe(200)
    expect(parse(res).redirectTo).toMatch(
      /^https:\/\/app\.example\.org\/cb\?code=[A-Za-z0-9_-]{43}&state=s1&iss=https%3A%2F%2Fmcp\.example\.com$/,
    )
    const tx = items()
    expect(tx).toHaveLength(7)
    expect(tx[0]?.Delete).toMatchObject({
      TableName: 'mcp',
      Key: { pk: `PENDING#${ID}`, sk: 'PENDING' },
      ConditionExpression: 'attribute_exists(pk)',
    })
    expect(tx[1]?.ConditionCheck?.Key).toEqual({ pk: `MEMBER#${SUB}`, sk: 'PROFILE' })
    expect(tx[2]?.ConditionCheck?.Key).toEqual({ pk: `BLOCK#SUB#${SUB}`, sk: 'BLOCK' })
    expect(tx[3]?.ConditionCheck?.Key).toEqual({ pk: 'BLOCK#EMAIL#me@x.test', sk: 'BLOCK' })
    expect(tx[4]?.Put).toMatchObject({ ConditionExpression: 'attribute_not_exists(pk)' })
    const grantItem: Record<string, unknown> = tx[5]?.Put?.Item ?? {}
    expect(tx[4]?.Put?.Item).toEqual({
      pk: `MEMBER#${SUB}`,
      sk: 'MCPSLOT#00',
      grantId: grantItem.grantId,
    })
    expect(grantItem.grantId).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(grantItem).toMatchObject({
      googleSub: SUB,
      clientId: 'client-new',
      slot: 0,
      refreshGen: 0,
      expiresAt: NOW + 600_000,
      gsi1pk: `MCPGRANTS#${SUB}`,
    })
    expect(tx[6]?.Put?.Item).toMatchObject({
      grantId: grantItem.grantId,
      redirectUri: pending.redirectUri,
      codeChallenge: 'challenge',
      expiresAt: NOW + 60_000,
    })
    const writes = commands().filter(
      (c) =>
        !(c instanceof GetCommand || c instanceof QueryCommand || c instanceof BatchGetCommand),
    )
    expect(writes).toHaveLength(1)
  })

  it('refuses when every slot holds a live grant of another client', async () => {
    const { call, transacts } = setup({
      slots: [[slot(0, 'g0'), slot(1, 'g1'), slot(2, 'g2')]],
      grants: [grant('g0'), grant('g1', { slot: 1 }), grant('g2', { slot: 2 })],
    })
    const res = await call('POST', approve)
    expect([res.statusCode, parse(res).error]).toEqual([409, 'connection_limit'])
    expect(parse(res).message).toBe(
      'You already have 3 connected apps. Disconnect one in Account first.',
    )
    expect(transacts()).toHaveLength(0)
  })

  it('replaces the same client grant on re-approval', async () => {
    const { call, items } = setup({
      slots: [[slot(0, 'g0'), slot(1, 'g1', 'client-new')]],
      grants: [grant('g0'), grant('g1', { slot: 1, clientId: 'client-new' })],
    })
    expect((await call('POST', approve)).statusCode).toBe(200)
    const tx = items()
    expect(tx[4]?.Put).toMatchObject({
      Item: { sk: 'MCPSLOT#01' },
      ConditionExpression: '#g = :seenGrant',
      ExpressionAttributeValues: { ':seenGrant': 'g1' },
    })
    expect(tx[7]?.Delete?.Key).toEqual(grantKey('g1'))
  })

  it('checks every lower slot is as it was read', async () => {
    const { call, items } = setup({
      slots: [[slot(0, 'g0'), slot(2, 'g2', 'client-new')]],
      grants: [grant('g0'), grant('g2', { slot: 2, clientId: 'client-new' })],
    })
    expect((await call('POST', approve)).statusCode).toBe(200)
    const checks = items()
      .slice(8)
      .map((item) => item.ConditionCheck)
    expect(checks).toEqual([
      {
        TableName: 'data',
        Key: { pk: `MEMBER#${SUB}`, sk: 'MCPSLOT#00' },
        ConditionExpression: '#g = :seenGrant',
        ExpressionAttributeNames: { '#g': 'grantId' },
        ExpressionAttributeValues: { ':seenGrant': 'g0' },
      },
      {
        TableName: 'data',
        Key: { pk: `MEMBER#${SUB}`, sk: 'MCPSLOT#01' },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    ])
  })

  it('retries when a lower slot changed since the read', async () => {
    const t = setup({
      slots: [[slot(0, 'g0'), slot(2, 'g2', 'client-new')]],
      grants: [grant('g0'), grant('g2', { slot: 2, clientId: 'client-new' })],
      transactions: [cancelled([...Array<string>(9).fill('None'), 'ConditionalCheckFailed'])],
    })
    expect((await t.call('POST', approve)).statusCode).toBe(200)
    expect(t.transacts()).toHaveLength(2)
  })

  it('maps cancellations to outcomes', async () => {
    const at0 = setup({ transactions: [reasonAt(0)] })
    expect((await at0.call('POST', approve)).statusCode).toBe(404)

    const at2 = setup({ transactions: [reasonAt(2)] })
    const res2 = await at2.call('POST', approve)
    expect([res2.statusCode, parse(res2).error]).toEqual([403, 'not_approved'])

    const at4 = setup({ transactions: [reasonAt(4), reasonAt(4), reasonAt(4)] })
    const res4 = await at4.call('POST', approve)
    expect([res4.statusCode, parse(res4).error]).toEqual([503, 'busy'])
    expect(at4.transacts()).toHaveLength(3)
    expect(at4.members.get).toHaveBeenCalledTimes(3)

    const raced = setup({
      transactions: [
        cancelled(['TransactionConflict']),
        cancelled(['TransactionConflict']),
        cancelled(['TransactionConflict']),
      ],
    })
    const resRaced = await raced.call('POST', approve)
    expect([resRaced.statusCode, parse(resRaced).error]).toEqual([503, 'busy'])

    const throttled = setup({ transactions: [reasonAt(0, 'ThrottlingError')] })
    const res503 = await throttled.call('POST', approve)
    expect([res503.statusCode, parse(res503).error]).toEqual([503, 'busy'])
  })

  it('answers busy when the client itself is throttled', async () => {
    const { call, send } = setup()
    const error = Object.assign(new Error('slow down'), { name: 'ThrottlingException' })
    send.mockRejectedValueOnce(error)
    const res = await call('POST', approve)
    expect([res.statusCode, parse(res).error]).toEqual([503, 'busy'])
  })

  it('builds the member check from the stored member, read on every attempt', async () => {
    const { call, items, members } = setup({
      storeMember: member({ mcpFenceAt: FENCE }),
      transactions: [reasonAt(1)],
    })
    const res = await call('POST', { ...approve, actor: actor({ member: member() }) })
    expect(res.statusCode).toBe(200)
    const check = items()[1]?.ConditionCheck
    expect(check?.ConditionExpression).toMatch(/#f = :fence$/)
    expect(check?.ExpressionAttributeValues?.[':fence']).toBe(FENCE)
    expect(members.get).toHaveBeenCalledTimes(2)
  })

  it('stops when the re-read finds the member blocked', async () => {
    const { call, transacts } = setup({
      members: [member(), member({ status: 'blocked' })],
      transactions: [reasonAt(1)],
    })
    const res = await call('POST', approve)
    expect([res.statusCode, parse(res).error]).toEqual([403, 'not_approved'])
    expect(transacts()).toHaveLength(1)
  })

  it('retries with the generation and expiry a refresh left behind', async () => {
    const E = NOW + 100_000
    const E2 = NOW + 200_000
    const { call, items } = setup({
      slots: [[slot(1, 'g1', 'client-new')]],
      batches: [
        { Responses: { data: [grant('g1', { slot: 1, clientId: 'client-new', expiresAt: E })] } },
        {
          Responses: {
            data: [grant('g1', { slot: 1, clientId: 'client-new', refreshGen: 2, expiresAt: E2 })],
          },
        },
      ],
      transactions: [reasonAt(7)],
    })
    expect((await call('POST', approve)).statusCode).toBe(200)
    expect(items(0)[7]?.Delete?.ExpressionAttributeValues).toEqual({
      ':seenGen': 1,
      ':seenExp': E,
    })
    expect(items(1)[7]?.Delete).toMatchObject({
      ConditionExpression: '#rg = :seenGen AND #exp = :seenExp',
      ExpressionAttributeValues: { ':seenGen': 2, ':seenExp': E2 },
    })
  })

  it('treats a grant first left unprocessed, then returned, as live', async () => {
    const { call, items } = setup({
      slots: [[slot(0, 'g0')]],
      batches: [
        { Responses: { data: [] }, UnprocessedKeys: { data: { Keys: [unprocessed('g0')] } } },
        { Responses: { data: [grant('g0')] } },
      ],
    })
    expect((await call('POST', approve)).statusCode).toBe(200)
    expect(items()[4]?.Put?.Item?.sk).toBe('MCPSLOT#01')
    expect(items()).toHaveLength(8)
  })

  it('keeps every round of a mixed batch', async () => {
    const { call, items, commands } = setup({
      slots: [[slot(0, 'gA'), slot(1, 'gB')]],
      batches: [
        {
          Responses: { data: [grant('gA')] },
          UnprocessedKeys: { data: { Keys: [unprocessed('gB')] } },
        },
        { Responses: { data: [grant('gB', { slot: 1 })] } },
      ],
    })
    expect((await call('POST', approve)).statusCode).toBe(200)
    expect(items()[4]?.Put?.Item?.sk).toBe('MCPSLOT#02')
    const batchGets = commands().filter((c): c is BatchGetCommand => c instanceof BatchGetCommand)
    expect(batchGets[1]?.input.RequestItems?.data?.Keys).toEqual([grantKey('gB')])
  })

  it('answers busy after five rounds of unprocessed keys', async () => {
    const stuck = { UnprocessedKeys: { data: { Keys: [unprocessed('g0')] } } }
    const { call, transacts } = setup({
      slots: [[slot(0, 'g0')]],
      batches: [stuck, stuck, stuck, stuck, stuck],
    })
    const res = await call('POST', approve)
    expect([res.statusCode, parse(res).message]).toEqual([503, 'Busy, try later.'])
    expect(transacts()).toHaveLength(0)
  })

  it.each([
    ['expired', { expiresAt: NOW }],
    ['fenced', { createdAt: '2026-10-01T00:00:00.000Z' }],
  ])('reclaims an %s grant in slot 0', async (_label, over) => {
    const { call, items } = setup({
      slots: [[slot(0, 'g0')]],
      grants: [grant('g0', { refreshGen: 3, ...over })],
    })
    expect((await call('POST', approve)).statusCode).toBe(200)
    const tx = items()
    expect(tx[4]?.Put?.ExpressionAttributeValues).toEqual({ ':seenGrant': 'g0' })
    expect(tx[7]?.Delete).toMatchObject({
      Key: grantKey('g0'),
      ExpressionAttributeValues: {
        ':seenGen': 3,
        ':seenExp': 'expiresAt' in over ? NOW : NOW + 1_000_000,
      },
    })
  })

  it('checks a dangling slot grant is still absent', async () => {
    const { call, items } = setup({ slots: [[slot(0, 'gone')]] })
    expect((await call('POST', approve)).statusCode).toBe(200)
    expect(items()[7]?.ConditionCheck).toMatchObject({
      Key: grantKey('gone'),
      ConditionExpression: 'attribute_not_exists(pk)',
    })
  })

  it('refuses an actor with no member item and writes nothing', async () => {
    const { call, transacts } = setup()
    const res = await call('POST', { ...approve, actor: actor({ member: undefined }) })
    expect([res.statusCode, parse(res).error]).toEqual([403, 'not_approved'])
    expect(transacts()).toHaveLength(0)
  })

  it('denies with access_denied and deletes the pending request', async () => {
    const { call, commands } = setup()
    const res = await call('POST', { body: { approve: false } })
    expect(parse(res).redirectTo).toBe(
      'https://app.example.org/cb?error=access_denied&state=s1&iss=https%3A%2F%2Fmcp.example.com',
    )
    const del = commands().find((c): c is DeleteCommand => c instanceof DeleteCommand)
    expect(del?.input.ConditionExpression).toBe('attribute_exists(pk)')
  })
})

const G = 'GGGGGGGGGGGGGGGGGGGGGG'
const admin = actor({ googleSub: '1', isAdmin: true, member: undefined })

describe('connected apps routes', () => {
  it('lists the member own apps with their member item', async () => {
    const { call, grantStore } = setup()
    const res = await call('GET', { path: '/api/account/apps' })
    expect(res.statusCode).toBe(200)
    expect(parse(res)).toEqual({ items: [{ grantId: 'G' }] })
    expect(grantStore.listForMember).toHaveBeenCalledWith(SUB, NOW, actor().member)
  })

  it('lists nothing for an actor without a member item', async () => {
    const { call, grantStore } = setup()
    const res = await call('GET', {
      path: '/api/account/apps',
      actor: actor({ member: undefined }),
    })
    expect(parse(res)).toEqual({ items: [] })
    expect(grantStore.listForMember).not.toHaveBeenCalled()
  })

  it('lets the admin list a member by the member item, and nothing for an unknown sub', async () => {
    const seven = member({ googleSub: '7' })
    const known = setup({ storeMember: seven })
    const res = await known.call('GET', { path: '/api/admin/members/7/apps', actor: admin })
    expect(res.statusCode).toBe(200)
    expect(known.grantStore.listForMember).toHaveBeenCalledWith('7', NOW, seven)
    const unknown = setup({ storeMember: undefined })
    const none = await unknown.call('GET', { path: '/api/admin/members/7/apps', actor: admin })
    expect(parse(none)).toEqual({ items: [] })
    expect(unknown.grantStore.listForMember).not.toHaveBeenCalled()
  })

  it('answers 404 to a non-admin on the admin path', async () => {
    const res = await setup().call('GET', { path: '/api/admin/members/7/apps' })
    expect(res.statusCode).toBe(404)
  })

  it('disconnects an own app, and answers 404 when the store refuses', async () => {
    const ok = setup()
    const done = await ok.call('DELETE', { path: `/api/account/apps/${G}` })
    expect([done.statusCode, parse(done)]).toEqual([200, {}])
    expect(ok.grantStore.revoke).toHaveBeenCalledWith(G, SUB)
    const other = setup({ revoked: false })
    const res = await other.call('DELETE', { path: `/api/account/apps/${G}` })
    expect(res.statusCode).toBe(404)
  })

  it('lets the admin disconnect for a member', async () => {
    const { call, grantStore } = setup()
    const res = await call('DELETE', { path: `/api/admin/members/7/apps/${G}`, actor: admin })
    expect(res.statusCode).toBe(200)
    expect(grantStore.revoke).toHaveBeenCalledWith(G, '7')
  })

  it('rejects bad ids and other methods', async () => {
    const { call } = setup()
    expect((await call('DELETE', { path: '/api/account/apps/short' })).statusCode).toBe(404)
    expect(
      (await call('GET', { path: '/api/admin/members/x/apps', actor: admin })).statusCode,
    ).toBe(404)
    expect((await call('POST', { path: '/api/account/apps' })).statusCode).toBe(405)
    expect((await call('GET', { path: `/api/account/apps/${G}` })).statusCode).toBe(405)
  })
})

describe('GET /api/me mcp flag', () => {
  it('adds mcp whenever MCP is enabled, published or not', async () => {
    for (const published of [false, true]) {
      const res = await setup({ published }).call('GET', { path: '/api/me' })
      expect(parse(res).mcp).toEqual({ connectionsPerMember: 3, published })
    }
  })

  it('leaves mcp out when MCP is not enabled', async () => {
    const res = await setup({ mcp: false }).call('GET', { path: '/api/me' })
    expect(parse(res)).not.toHaveProperty('mcp')
  })
})
