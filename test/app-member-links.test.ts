import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { BlocklistEntry, BlocklistStore } from '../src/check/blocklist.js'
import type { Actor } from '../functions/app/actor.js'
import { createApi } from '../functions/app/api.js'
import type { DocOutput, DocSend } from '../functions/app/dynamo.js'
import type { IdClaims } from '../functions/app/id-token.js'
import type { InviteStore } from '../functions/app/invite-store.js'
import { dynamoLinkStore } from '../functions/app/link-store.js'
import { dynamoMemberQuota } from '../functions/app/member-quota.js'
import type { RequestStore } from '../functions/app/request-store.js'
import { isBlockedCode } from '../src/shared/blocked-codes.js'
import { generateCode } from '../src/shared/link-code.js'
import { linkKey } from '../src/shared/link-item.js'
import { disabledMailer } from './helpers/mailer.js'
import { settingsFromConfig, type RuntimeSettings } from '../src/shared/settings.js'
import { testBlockedCodes } from './helpers/blocked-codes.js'

const A = '111'
const B = '222'
const ADMIN_SUB = '1234567890'
const NOW_MS = Date.UTC(2026, 11, 2, 6)
const NOW = new Date(NOW_MS).toISOString()
const HOUR = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()
const config = loadConfig('test/fixtures/deploy.json')
const base = settingsFromConfig(config, { app: `app.${config.domain}` })
const settings: RuntimeSettings = {
  ...base,
  limits: {
    ...base.limits,
    linksPerUserPerDay: 20,
    editCooldownHours: 24,
    deletedLinkRecoveryDays: 7,
  },
}
const LOCKED = `This link was disabled by ${settings.domain}. Contact ${settings.contactEmail}.`
const WEBRISK = { source: 'webrisk', threats: ['MALWARE'], at: NOW, notice: 'n' }
const BLOCKLIST = { source: 'blocklist', entryId: 'abcdefghijkl', at: NOW, notice: 'n' }

function actor(googleSub: string): Actor {
  const claims: IdClaims = {
    sub: `cognito-${googleSub}`,
    email: googleSub === ADMIN_SUB ? 'ops@example.com' : `${googleSub}@x.test`,
    emailVerified: true,
    googleSub,
    hd: null,
  }
  return {
    claims,
    googleSub,
    emailNorm: claims.email,
    isAdmin: googleSub === ADMIN_SUB,
    state: 'member',
  }
}

const conflict = () => new ConditionalCheckFailedException({ message: 'failed', $metadata: {} })

type Input = Record<string, unknown> & {
  Key: { pk: string; sk: string }
  UpdateExpression?: string
  ConditionExpression?: string
  ExpressionAttributeValues?: Record<string, unknown>
}

function harness(stored: Record<string, Record<string, unknown>>, entries: BlocklistEntry[] = []) {
  const items = new Map<string, Record<string, unknown>>(
    Object.entries(stored).map(([code, extra]) => [
      code,
      {
        ...linkKey(code),
        code,
        status: 'active',
        createdAt: NOW,
        destination: 'https://example.org/',
        ...extra,
      },
    ]),
  )
  const state: { quotaFull: boolean; linkUpdate?: (input: Input) => DocOutput } = {
    quotaFull: false,
  }
  const respond = (command: Parameters<DocSend>[0]): DocOutput => {
    const input = command.input as unknown as Input
    if (command instanceof GetCommand) return { Item: items.get(input.Key.pk.slice(5)) }
    if (command instanceof QueryCommand) return { Items: [] }
    if (command instanceof PutCommand) return {}
    if (command instanceof UpdateCommand) {
      if (input.Key.pk.startsWith('MEMBER#')) {
        if (state.quotaFull && input.UpdateExpression?.startsWith('ADD links :one')) {
          throw conflict()
        }
        return {}
      }
      if (state.linkUpdate) return state.linkUpdate(input)
      return { Attributes: items.get(input.Key.pk.slice(5)) }
    }
    throw new Error('unexpected command')
  }
  const send = vi.fn<DocSend>((command) => new Promise((resolve) => resolve(respond(command))))
  const checkLink = vi.fn().mockResolvedValue({
    ok: true,
    reached: true,
    addresses: ['https://example.net/'],
    chain: ['example.net/'],
  })
  const readDays = vi.fn().mockResolvedValue([])
  const links = dynamoLinkStore('data', send, settings.limits, generateCode, (c) =>
    isBlockedCode(testBlockedCodes, c),
  )
  const api = createApi({
    links,
    quota: dynamoMemberQuota({
      tableName: 'data',
      send,
      limits: settings.limits,
      timeZone: 'Asia/Dubai',
    }),
    readDays,
    checkLink,
    blocklist: { list: vi.fn().mockResolvedValue(entries) } as unknown as BlocklistStore,
    blockedCodes: testBlockedCodes,
    startJob: vi.fn(),
    requests: { get: vi.fn() } as unknown as RequestStore,
    messages: {} as never,
    invites: {} as InviteStore,
    members: {} as never,
    tableName: 'data',
    send,
    mailer: disabledMailer(),
    loadAddressKey: () => Promise.resolve('k'),
    admin: { email: 'ops@example.com', googleSub: ADMIN_SUB },
    settings,
    domain: 'example.com',
    maxRedirectHops: 5,
    timeZone: 'Asia/Dubai',
    now: () => NOW_MS,
  })
  const call = async (sub: string, method: string, path: string, body?: unknown) => {
    const res = await api({
      method,
      path,
      query: {},
      body,
      claims: actor(sub).claims,
      actor: actor(sub),
    })
    return { status: res.statusCode, body: JSON.parse(String(res.body)) as Record<string, unknown> }
  }
  const writePk = (input: Input): string =>
    input.Key?.pk ?? (input as unknown as { Item: { pk: string } }).Item.pk
  const inputs = (kind: 'link' | 'member') =>
    send.mock.calls
      .map(([command]) => command)
      .filter((command) => command instanceof UpdateCommand || command instanceof PutCommand)
      .map((command) => command.input as unknown as Input)
      .filter((input) => writePk(input).startsWith('MEMBER#') === (kind === 'member'))
  const linkWrites = () => inputs('link')
  return { items, state, send, checkLink, readDays, links, call, inputs, linkWrites }
}

describe('member link access', () => {
  it('hides another member link from B and shows it to the admin', async () => {
    const h = harness({ abc1234: { ownerId: A } })
    const tries: [string, string, unknown?][] = [
      ['GET', '/api/links/abc1234'],
      ['PATCH', '/api/links/abc1234', { disabled: true }],
      ['DELETE', '/api/links/abc1234'],
      ['GET', '/api/links/abc1234/stats'],
      ['POST', '/api/links/abc1234/restore'],
    ]
    for (const [method, path, body] of tries) {
      expect(await h.call(B, method, path, body)).toEqual({
        status: 404,
        body: { error: 'not_found' },
      })
    }
    h.items.get('abc1234')!.deletedAt = NOW
    expect((await h.call(B, 'POST', '/api/links/abc1234/restore')).status).toBe(404)
    expect(h.send.mock.calls.every(([command]) => command instanceof GetCommand)).toBe(true)
    expect(h.readDays).not.toHaveBeenCalled()
    delete h.items.get('abc1234')!.deletedAt

    await h.call(B, 'GET', '/api/links')
    const query = h.send.mock.calls.map(([c]) => c).find((c) => c instanceof QueryCommand)!
    expect((query.input as unknown as Input).ExpressionAttributeValues).toMatchObject({
      ':pk': 'OWNER#222',
    })

    for (const [method, path, body] of tries.slice(0, 4)) {
      expect((await h.call(ADMIN_SUB, method, path, body)).status).toBe(200)
    }
    h.items.get('abc1234')!.deletedAt = NOW
    expect((await h.call(ADMIN_SUB, 'POST', '/api/links/abc1234/restore')).status).toBe(200)
  })

  it('hides a tombstone from a member and shows it to the admin', async () => {
    const h = harness({ gone: { status: 'removed' } })
    expect((await h.call(A, 'GET', '/api/links/gone')).status).toBe(404)
    expect((await h.call(ADMIN_SUB, 'GET', '/api/links/gone')).status).toBe(200)
  })
})

describe('member create', () => {
  const RESERVE = {
    TableName: 'data',
    Key: { pk: 'MEMBER#111', sk: 'DAY#2026-12-02' },
    UpdateExpression: 'ADD links :one SET #ttl = if_not_exists(#ttl, :ttl)',
    ConditionExpression: 'attribute_not_exists(links) OR links < :max',
    ExpressionAttributeNames: { '#ttl': 'ttl' },
    ExpressionAttributeValues: { ':one': 1, ':max': 20, ':ttl': NOW_MS / 1000 + 3 * 86_400 },
  }
  const RELEASE = {
    TableName: 'data',
    Key: { pk: 'MEMBER#111', sk: 'DAY#2026-12-02' },
    UpdateExpression: 'ADD links :minus',
    ConditionExpression: 'links > :zero',
    ExpressionAttributeValues: { ':minus': -1, ':zero': 0 },
  }
  const body = { destination: 'https://example.net/' }

  it('lets a member create a custom code', async () => {
    const h = harness({})
    const res = await h.call(A, 'POST', '/api/links', { ...body, code: 'Mine' })
    expect(res.status).toBe(201)
    expect((res.body.link as { code: string }).code).toBe('mine')
    expect(h.linkWrites().map((input) => input.Item)).toMatchObject([{ pk: 'LINK#mine' }])
  })

  it('refuses a blocked member code before any read', async () => {
    const h = harness({})
    const res = await h.call(A, 'POST', '/api/links', { ...body, code: 'paypal' })
    expect(res).toEqual({
      status: 400,
      body: { error: 'code_unavailable', message: "This code isn't available." },
    })
    expect(h.send).not.toHaveBeenCalled()
  })

  it('answers code_taken from one read, before reserving or checking', async () => {
    const h = harness({ taken: { ownerId: B } })
    const res = await h.call(A, 'POST', '/api/links', { ...body, code: 'taken' })
    expect(res).toEqual({ status: 409, body: { error: 'code_taken' } })
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send.mock.calls[0]![0]).toBeInstanceOf(GetCommand)
    expect(h.checkLink).not.toHaveBeenCalled()
  })

  it('answers 429 at the daily limit without a link check', async () => {
    const h = harness({})
    h.state.quotaFull = true
    const res = await h.call(A, 'POST', '/api/links', body)
    expect(res).toEqual({
      status: 429,
      body: { error: 'link_limit', message: 'You can create 20 links a day. Try again tomorrow.' },
    })
    expect(h.checkLink).not.toHaveBeenCalled()
    expect(h.inputs('member')).toEqual([RESERVE])
  })

  it('releases the reservation when the check refuses or throws', async () => {
    const h = harness({})
    h.checkLink.mockResolvedValueOnce({ ok: false, reason: 'web_risk', threats: ['MALWARE'] })
    expect((await h.call(A, 'POST', '/api/links', body)).status).toBe(422)
    expect(h.inputs('member')).toEqual([RESERVE, RELEASE])
    h.send.mockClear()
    h.checkLink.mockRejectedValueOnce(new Error('boom'))
    await expect(h.call(A, 'POST', '/api/links', body)).rejects.toThrow('boom')
    expect(h.inputs('member')).toEqual([RESERVE, RELEASE])
  })

  it('keeps the reservation on 201', async () => {
    const h = harness({})
    expect((await h.call(A, 'POST', '/api/links', body)).status).toBe(201)
    expect(h.inputs('member')).toEqual([RESERVE])
  })

  it('does not reserve for the admin', async () => {
    const h = harness({})
    expect((await h.call(ADMIN_SUB, 'POST', '/api/links', { ...body, code: 'mine' })).status).toBe(
      201,
    )
    expect(h.inputs('member')).toEqual([])
  })
})

describe('edit cooldown', () => {
  const patch = { destination: 'https://example.net/' }

  it('answers 429 inside the cooldown before the link check', async () => {
    const h = harness({ abc: { ownerId: A, destinationEditedAt: iso(NOW_MS - 2 * HOUR) } })
    expect(await h.call(A, 'PATCH', '/api/links/abc', patch)).toEqual({
      status: 429,
      body: {
        error: 'edit_cooldown',
        message: `You can change this destination again after ${iso(NOW_MS + 22 * HOUR)}.`,
      },
    })
    expect(h.checkLink).not.toHaveBeenCalled()
    expect(h.linkWrites()).toEqual([])
  })

  it('guards a member change after the cooldown with the cutoff clause', async () => {
    const h = harness({ abc: { ownerId: A, destinationEditedAt: iso(NOW_MS - 25 * HOUR) } })
    expect((await h.call(A, 'PATCH', '/api/links/abc', patch)).status).toBe(200)
    const [input] = h.inputs('link')
    expect(input).toMatchObject({
      UpdateExpression:
        'SET updatedAt = :now, destination = :destination, destinationEditedAt = :now, #search = :search, ' +
        'redirectChain = :chain, lastCheckedAt = :checked',
      ConditionExpression:
        'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(deletedAt) AND ' +
        'ownerId = :owner AND attribute_not_exists(safetyDisabled) AND ' +
        'attribute_not_exists(adminDisabled) AND (attribute_not_exists(destinationEditedAt) OR ' +
        'destinationEditedAt <= :cutoff)',
      ExpressionAttributeValues: { ':owner': A, ':cutoff': iso(NOW_MS - 24 * HOUR) },
    })
  })

  it('answers 429 when the guarded write loses a race', async () => {
    const h = harness({ abc: { ownerId: A } })
    h.state.linkUpdate = () => {
      h.items.get('abc')!.destinationEditedAt = NOW
      throw conflict()
    }
    const res = await h.call(A, 'PATCH', '/api/links/abc', patch)
    expect([res.status, res.body.error]).toEqual([429, 'edit_cooldown'])
  })

  it('lets the admin change a destination inside the cooldown without the clause', async () => {
    const h = harness({ abc: { ownerId: A, destinationEditedAt: iso(NOW_MS - 2 * HOUR) } })
    expect((await h.call(ADMIN_SUB, 'PATCH', '/api/links/abc', patch)).status).toBe(200)
    const [input] = h.inputs('link')
    expect(input!.ConditionExpression).toBe(
      'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(deletedAt)',
    )
    expect(input!.UpdateExpression).toContain('destinationEditedAt = :now')
  })
})

describe('admin flags', () => {
  it('disables its own link with the admin owner and no Cognito sub', async () => {
    const h = harness({ abc: { ownerId: ADMIN_SUB } })
    const update = vi.spyOn(h.links, 'update')
    expect((await h.call(ADMIN_SUB, 'PATCH', '/api/links/abc', { disabled: true })).status).toBe(
      200,
    )
    expect(update).toHaveBeenCalledWith('abc', { disabled: true }, [ADMIN_SUB], NOW)
    expect(h.inputs('link')[0]!.UpdateExpression).toContain('ownerDisabled = :true')
  })

  it("disables a member's link as an admin hold", async () => {
    const h = harness({ abc: { ownerId: A } })
    expect((await h.call(ADMIN_SUB, 'PATCH', '/api/links/abc', { disabled: true })).status).toBe(
      200,
    )
    expect(h.inputs('link')[0]!.UpdateExpression).toContain('adminDisabled = :true')
  })

  it('clears a Web Risk hold and re-derives the status', async () => {
    const h = harness({
      abc: { ownerId: A, status: 'disabled', safetyDisabled: WEBRISK },
      def: { ownerId: A, status: 'disabled', safetyDisabled: WEBRISK, ownerDisabled: true },
    })
    const clear = { clearSafety: true }
    expect((await h.call(ADMIN_SUB, 'PATCH', '/api/links/abc', clear)).status).toBe(200)
    expect((await h.call(ADMIN_SUB, 'PATCH', '/api/links/def', clear)).status).toBe(200)
    const [first, second] = h.inputs('link')
    expect(first).toMatchObject({
      UpdateExpression: 'SET #s = :status, updatedAt = :now REMOVE safetyDisabled',
      ConditionExpression:
        'attribute_exists(safetyDisabled) AND #s <> :removed AND safetyDisabled.#src <> :blocklist',
      ExpressionAttributeValues: { ':status': 'active' },
    })
    expect(second!.ExpressionAttributeValues).toMatchObject({ ':status': 'disabled' })
    expect(h.checkLink).not.toHaveBeenCalled()
  })

  it('refuses to clear a hold while the destination or a redirect hop matches an active blocklist entry', async () => {
    const entry = (value: string, state: BlocklistEntry['state']): BlocklistEntry => ({
      entryId: value,
      kind: 'domain',
      value,
      type: 'malware',
      reason: 'r',
      addedBy: 'ops@example.com',
      createdAt: NOW,
      state,
    })
    const h = harness(
      {
        dest: { ownerId: A, status: 'disabled', safetyDisabled: WEBRISK },
        hop: {
          ownerId: A,
          status: 'disabled',
          safetyDisabled: { source: 'admin-check', reason: 'web_risk', at: NOW, notice: 'n' },
          destination: 'https://clean.test/',
          redirectChain: ['clean.test/', 'evil.test/landing'],
        },
      },
      [entry('example.org', 'active'), entry('evil.test', 'active')],
    )
    const clear = { clearSafety: true }
    const refusal = {
      status: 409,
      body: {
        error: 'blocklist_hold',
        message:
          'This link matches a blocklist entry. Remove or re-enable it from the blocklist entry.',
      },
    }
    expect(await h.call(ADMIN_SUB, 'PATCH', '/api/links/dest', clear)).toEqual(refusal)
    expect(await h.call(ADMIN_SUB, 'PATCH', '/api/links/hop', clear)).toEqual(refusal)
    expect(h.linkWrites()).toEqual([])
  })

  it('clears a hold when only removed or preview entries match', async () => {
    const h = harness({ abc: { ownerId: A, status: 'disabled', safetyDisabled: WEBRISK } }, [
      {
        entryId: 'e1',
        kind: 'domain',
        value: 'example.org',
        type: 'malware',
        reason: 'r',
        addedBy: 'ops@example.com',
        createdAt: NOW,
        state: 'removed',
      },
      {
        entryId: 'e2',
        kind: 'address',
        value: 'example.org',
        type: 'malware',
        reason: 'r',
        addedBy: 'ops@example.com',
        createdAt: NOW,
        state: 'preview',
      },
    ])
    const res = await h.call(ADMIN_SUB, 'PATCH', '/api/links/abc', { clearSafety: true })
    expect(res.status).toBe(200)
    expect(h.inputs('link')).toHaveLength(1)
  })

  it('refuses to clear a missing or blocklist hold, and refuses a member', async () => {
    const h = harness({
      none: { ownerId: A },
      blk: { ownerId: A, status: 'disabled', safetyDisabled: BLOCKLIST },
    })
    const clear = { clearSafety: true }
    expect(await h.call(ADMIN_SUB, 'PATCH', '/api/links/none', clear)).toEqual({
      status: 409,
      body: { error: 'no_safety_hold' },
    })
    expect(await h.call(ADMIN_SUB, 'PATCH', '/api/links/blk', clear)).toEqual({
      status: 409,
      body: {
        error: 'blocklist_hold',
        message: 'Remove or re-enable it from the blocklist entry.',
      },
    })
    expect(await h.call(A, 'PATCH', '/api/links/none', clear)).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    })
    expect(h.linkWrites()).toEqual([])
  })
})

describe('locked and deleted links', () => {
  it.each([
    ['adminDisabled', true],
    ['safetyDisabled', WEBRISK],
  ])('locks a member out of a link with %s', async (flag, value) => {
    const h = harness({ abc: { ownerId: A, status: 'disabled', [flag]: value } })
    for (const [method, body] of [
      ['PATCH', { disabled: true }],
      ['DELETE', undefined],
    ] as const) {
      expect(await h.call(A, method, '/api/links/abc', body)).toEqual({
        status: 409,
        body: { error: 'link_locked', message: LOCKED },
      })
    }
    expect(h.linkWrites()).toEqual([])
    expect((await h.call(ADMIN_SUB, 'PATCH', '/api/links/abc', { disabled: true })).status).toBe(
      200,
    )
    expect((await h.call(ADMIN_SUB, 'DELETE', '/api/links/abc')).status).toBe(200)
  })

  it('soft deletes with the exact input and refuses a second delete', async () => {
    const h = harness({ abc: { ownerId: A } })
    h.state.linkUpdate = () => ({
      Attributes: { ...h.items.get('abc'), deletedAt: NOW, status: 'disabled' },
    })
    const res = await h.call(A, 'DELETE', '/api/links/abc')
    expect(res.status).toBe(200)
    expect(res.body.link).toMatchObject({
      deletedAt: NOW,
      restoreUntil: iso(NOW_MS + 7 * 24 * HOUR),
    })
    expect(h.inputs('link')).toEqual([
      {
        TableName: 'data',
        Key: linkKey('abc'),
        UpdateExpression: 'SET deletedAt = :now, #s = :disabled, updatedAt = :now',
        ConditionExpression:
          'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(deletedAt) AND ' +
          'ownerId = :owner AND attribute_not_exists(safetyDisabled) AND ' +
          'attribute_not_exists(adminDisabled)',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: {
          ':now': NOW,
          ':disabled': 'disabled',
          ':removed': 'removed',
          ':owner': A,
        },
        ReturnValues: 'ALL_NEW',
      },
    ])
    h.items.get('abc')!.deletedAt = NOW
    expect(await h.call(A, 'DELETE', '/api/links/abc')).toEqual({
      status: 409,
      body: { error: 'link_deleted', message: 'Restore this link first.' },
    })
    expect(await h.call(ADMIN_SUB, 'PATCH', '/api/links/abc', { disabled: true })).toEqual({
      status: 409,
      body: { error: 'link_deleted', message: 'Restore this link first.' },
    })
  })

  it('restores a link deleted six days ago, still owner-disabled, without a reservation', async () => {
    const deletedAt = iso(NOW_MS - 6 * 24 * HOUR)
    const h = harness({
      abc: { ownerId: A, status: 'disabled', ownerDisabled: true, deletedAt },
    })
    expect((await h.call(A, 'POST', '/api/links/abc/restore')).status).toBe(200)
    const [input] = h.inputs('link')
    expect(input).toMatchObject({
      UpdateExpression: 'REMOVE deletedAt, deletedBy SET #s = :status, updatedAt = :now',
      ConditionExpression:
        'deletedAt = :deletedAt AND deletedAt > :cutoff AND attribute_not_exists(purging) AND ' +
        'attribute_exists(ownerDisabled) AND attribute_not_exists(adminDisabled) AND ' +
        'attribute_not_exists(safetyDisabled) AND attribute_not_exists(deletedBy) AND ' +
        'ownerId = :owner',
      ExpressionAttributeValues: {
        ':status': 'disabled',
        ':deletedAt': deletedAt,
        ':cutoff': iso(NOW_MS - 7 * 24 * HOUR),
      },
    })
    expect(h.inputs('member')).toEqual([])
  })

  it('answers restore_expired when the restore fails and link_not_deleted without deletedAt', async () => {
    const h = harness({
      abc: { ownerId: A, status: 'disabled', deletedAt: NOW },
      live: { ownerId: A },
    })
    h.state.linkUpdate = () => {
      throw conflict()
    }
    expect(await h.call(A, 'POST', '/api/links/abc/restore')).toEqual({
      status: 409,
      body: { error: 'restore_expired', message: 'This link can no longer be restored.' },
    })
    expect(await h.call(A, 'POST', '/api/links/live/restore')).toEqual({
      status: 409,
      body: { error: 'link_not_deleted' },
    })
  })
})
