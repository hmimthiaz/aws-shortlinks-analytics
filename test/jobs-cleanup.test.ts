import {
  AdminDeleteUserCommand,
  ListUsersCommand,
  type UserType,
} from '@aws-sdk/client-cognito-identity-provider'
import { DeleteCommand, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DocCommand, DocOutput } from '../functions/app/dynamo.js'
import {
  runCleanup,
  STOP_MARGIN_MS,
  type CleanupDeps,
  type CognitoCommand,
  type Purger,
} from '../functions/jobs/cleanup.js'
import { addressDigest } from '../src/shared/address-key.js'
import { DAY_MS } from '../src/shared/time.js'

const NOW = Date.parse('2026-12-03T10:00:00.000Z')
const ADMIN = '999'
const KEY = 'address-key'
const U1_EMAIL = 'one@example.com'
const U1_ADDR = `ADDR#${addressDigest(KEY, U1_EMAIL)}`
const daysAgo = (days: number) => new Date(NOW - days * DAY_MS)
const isoDaysAgo = (days: number) => daysAgo(days).toISOString()
const PLENTY = () => 10 * 60_000

function user(username: string, sub: string | null, created: Date, email?: string): UserType {
  const attributes = [
    ...(sub === null
      ? []
      : [{ Name: 'identities', Value: JSON.stringify([{ providerName: 'Google', userId: sub }]) }]),
    ...(email ? [{ Name: 'email', Value: email }] : []),
  ]
  return { Username: username, UserCreateDate: created, Attributes: attributes }
}

interface Setup {
  users?: UserType[]
  items?: Record<string, Record<string, unknown>>
  pages?: DocOutput[]
  state?: Record<string, unknown>
  purger?: Purger
  failItem?: string
  revokeEveryGrant?: CleanupDeps['revokeEveryGrant']
}

function setup(options: Setup = {}) {
  const items = { ...options.items }
  if (options.state) items['JOB#cleanup'] = options.state
  const pages = options.pages ?? [{ Items: [] }]
  const scans: Record<string, unknown>[] = []
  const puts: Record<string, unknown>[] = []
  const deletes: Record<string, unknown>[] = []
  const deletedUsers: string[] = []

  const route = (command: DocCommand): DocOutput => {
    const input = command.input as Record<string, unknown>
    if (command instanceof GetCommand) {
      const key = input.Key as { pk: string }
      const item = items[key.pk]
      return item ? { Item: item } : {}
    }
    if (command instanceof ScanCommand) {
      scans.push(input)
      return pages[scans.length - 1] ?? {}
    }
    if (command instanceof PutCommand) {
      puts.push(input.Item as Record<string, unknown>)
      return {}
    }
    if (command instanceof DeleteCommand) {
      deletes.push(input)
      return {}
    }
    throw new Error('unexpected command')
  }
  const send = vi.fn((command: DocCommand) => Promise.resolve().then(() => route(command)))

  const routeCognito = (command: CognitoCommand) => {
    if (command instanceof ListUsersCommand) return { Users: options.users ?? [] }
    if (command instanceof AdminDeleteUserCommand) {
      deletedUsers.push(String(command.input.Username))
      return {}
    }
    throw new Error('unexpected command')
  }
  const cognitoSend = vi.fn((command: CognitoCommand) =>
    Promise.resolve().then(() => routeCognito(command)),
  )

  const expire = vi.fn((inviteId: string) =>
    inviteId === options.failItem
      ? Promise.reject(new Error('boom'))
      : Promise.resolve({ ok: true as const }),
  )
  const sweep = vi.fn(() => Promise.resolve(undefined))

  const deps: CleanupDeps = {
    tableName: 'data',
    userPoolId: 'pool',
    adminGoogleSub: ADMIN,
    limits: { strangerCleanupDays: 7, deletedLinkRecoveryDays: 7, deletedAccountRecoveryDays: 7 },
    cognitoSend,
    send,
    loadAddressKey: () => Promise.resolve(KEY),
    invites: { expire },
    members: {
      get: (sub) => Promise.resolve(items[`MEMBER#${sub}`] as never),
    },
    sweep,
    ...(options.purger ? { purger: options.purger } : {}),
    ...(options.revokeEveryGrant ? { revokeEveryGrant: options.revokeEveryGrant } : {}),
  }
  return { deps, scans, puts, deletes, deletedUsers, expire, sweep }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('strangers', () => {
  it('deletes only users with no member, request or invite', async () => {
    const t = setup({
      users: [user('u1', '111', daysAgo(10), U1_EMAIL), user('u2', '222', daysAgo(10))],
      items: { 'MEMBER#222': { googleSub: '222', status: 'active' } },
    })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.deletedUsers).toEqual(['u1'])
  })

  it('logs a failing stranger by item kind only, without the Google ID', async () => {
    const t = setup({ users: [user('u1', '111', daysAgo(10))] })
    t.deps.members.get = () => Promise.reject(new Error('boom'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await runCleanup(t.deps, NOW, PLENTY)
    expect(error).toHaveBeenCalledExactlyOnceWith('Cleanup item failed', {
      kind: 'MEMBER',
      error: 'Error',
    })
  })

  it('keeps users younger than the cleanup age', async () => {
    const t = setup({ users: [user('u1', '111', daysAgo(3))] })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.deletedUsers).toEqual([])
  })

  it('never deletes the admin', async () => {
    const t = setup({ users: [user('a1', ADMIN, daysAgo(30))] })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.deletedUsers).toEqual([])
  })

  it('keeps a user with a live request', async () => {
    const t = setup({
      users: [user('u1', '111', daysAgo(10))],
      items: { 'REQUEST#111': { googleSub: '111', expiresAt: NOW + DAY_MS } },
    })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.deletedUsers).toEqual([])
  })

  it('keeps a user whose address holds a live invite', async () => {
    const t = setup({
      users: [user('u1', '111', daysAgo(10), U1_EMAIL)],
      items: { [U1_ADDR]: { liveInvite: 'inv', liveInviteUntil: NOW + DAY_MS } },
    })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.deletedUsers).toEqual([])
  })

  it('treats an expired invite claim as none', async () => {
    const t = setup({
      users: [user('u1', '111', daysAgo(10), U1_EMAIL)],
      items: { [U1_ADDR]: { liveInvite: 'inv', liveInviteUntil: NOW - 1 } },
    })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.deletedUsers).toEqual(['u1'])
  })

  it('skips users whose identities cannot be parsed', async () => {
    const t = setup({
      users: [
        {
          Username: 'u1',
          UserCreateDate: daysAgo(10),
          Attributes: [{ Name: 'identities', Value: '{not json' }],
        },
        user('u2', null, daysAgo(10)),
      ],
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.deletedUsers).toEqual([])
  })
})

describe('table pass', () => {
  const purger = () => ({
    link: vi.fn(() => Promise.resolve()),
    account: vi.fn(() => Promise.resolve()),
  })

  it('expires open invites past their expiry', async () => {
    const t = setup({
      pages: [
        {
          Items: [
            { pk: 'INVITE#i1', sk: 'INVITE', inviteId: 'i1', state: 'open', expiresAt: NOW - 1 },
            { pk: 'INVITE#i2', sk: 'INVITE', inviteId: 'i2', state: 'open', expiresAt: NOW + 1 },
          ],
        },
      ],
    })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.expire).toHaveBeenCalledTimes(1)
    expect(t.expire).toHaveBeenCalledWith('i1', NOW)
  })

  it('deletes an expired pending request and its user', async () => {
    const t = setup({
      users: [user('u4', '444', daysAgo(1))],
      pages: [
        {
          Items: [
            {
              pk: 'REQUEST#444',
              sk: 'REQUEST',
              googleSub: '444',
              state: 'pending',
              expiresAt: NOW - 1,
            },
          ],
        },
      ],
    })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.deletes).toEqual([
      {
        TableName: 'data',
        Key: { pk: 'REQUEST#444', sk: 'REQUEST' },
        ConditionExpression: '#st = :state AND expiresAt <= :now',
        ExpressionAttributeNames: { '#st': 'state' },
        ExpressionAttributeValues: { ':state': 'pending', ':now': NOW },
      },
    ])
    expect(t.deletedUsers).toEqual(['u4'])
  })

  it('hands deleted links past recovery to the purger', async () => {
    const p = purger()
    const old = isoDaysAgo(8)
    const t = setup({
      purger: p,
      pages: [
        {
          Items: [
            { pk: 'LINK#old', sk: 'LINK', code: 'old', deletedAt: old },
            { pk: 'LINK#new', sk: 'LINK', code: 'new', deletedAt: isoDaysAgo(6) },
          ],
        },
      ],
    })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(p.link).toHaveBeenCalledTimes(1)
    expect(p.link).toHaveBeenCalledWith('old', NOW, old)
  })

  it('hands deleted accounts past recovery to the purger', async () => {
    const p = purger()
    const t = setup({
      purger: p,
      users: [user('u3', '333', daysAgo(1))],
      pages: [
        {
          Items: [
            {
              pk: 'MEMBER#333',
              sk: 'PROFILE',
              googleSub: '333',
              status: 'deleted',
              deletedAt: isoDaysAgo(8),
            },
            {
              pk: `MEMBER#${ADMIN}`,
              sk: 'PROFILE',
              googleSub: ADMIN,
              status: 'deleted',
              deletedAt: isoDaysAgo(8),
            },
          ],
        },
      ],
    })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(p.account).toHaveBeenCalledTimes(1)
    expect(p.account).toHaveBeenCalledWith('333', ['u3'], NOW, isoDaysAgo(8))
  })

  it('does nothing for purge candidates without a purger', async () => {
    const t = setup({
      pages: [
        {
          Items: [
            { pk: 'LINK#old', sk: 'LINK', code: 'old', deletedAt: isoDaysAgo(8) },
            {
              pk: 'MEMBER#333',
              sk: 'PROFILE',
              googleSub: '333',
              status: 'deleted',
              deletedAt: isoDaysAgo(8),
            },
          ],
        },
      ],
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(runCleanup(t.deps, NOW, PLENTY)).resolves.toMatchObject({ finished: true })
    expect(error).not.toHaveBeenCalled()
  })

  it('revokes every MCP grant while MCP is off', async () => {
    const revokeEveryGrant = vi.fn(() => Promise.resolve(true))
    const grant = { pk: 'MCPGRANT#g1', sk: 'GRANT', grantId: 'g1', googleSub: '42' }
    const t = setup({ revokeEveryGrant, pages: [{ Items: [grant] }] })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.scans[0]!.FilterExpression).toContain('begins_with(pk, :grant)')
    expect(t.scans[0]!.ExpressionAttributeValues).toMatchObject({ ':grant': 'MCPGRANT#' })
    expect(revokeEveryGrant).toHaveBeenCalledWith('g1', '42')
  })

  it('leaves MCP grants out of the scan while MCP is on', async () => {
    const t = setup()
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.scans[0]!.FilterExpression).not.toContain(':grant')
    expect(t.scans[0]!.ExpressionAttributeValues).not.toHaveProperty(':grant')
  })

  it('sweeps active unswept blocklist entries', async () => {
    const t = setup({
      pages: [{ Items: [{ pk: 'BLOCKLIST', sk: 'ENTRY#e1', entryId: 'e1', state: 'active' }] }],
    })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.sweep).toHaveBeenCalledWith('e1')
  })

  it('logs a failing item and carries on', async () => {
    const t = setup({
      failItem: 'i1',
      pages: [
        {
          Items: [
            { pk: 'INVITE#i1', sk: 'INVITE', inviteId: 'i1', state: 'open', expiresAt: NOW - 1 },
            { pk: 'INVITE#i2', sk: 'INVITE', inviteId: 'i2', state: 'open', expiresAt: NOW - 1 },
          ],
        },
      ],
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await runCleanup(t.deps, NOW, PLENTY)
    expect(error).toHaveBeenCalledWith('Cleanup item failed', { kind: 'INVITE', error: 'Error' })
    expect(t.expire).toHaveBeenCalledWith('i2', NOW)
  })
})

describe('resume', () => {
  it('starts from the saved cursor', async () => {
    const cursor = { pk: 'X', sk: 'Y' }
    const t = setup({ state: { cursor, startedOn: '2026-12-02', processed: 5 } })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.scans[0]!.ExclusiveStartKey).toEqual(cursor)
    expect(t.puts.at(-1)).toMatchObject({ startedOn: '2026-12-02', processed: 5 })
  })

  it('saves the cursor and stops when time runs short', async () => {
    const pageKey = { pk: 'INVITE#a', sk: 'INVITE' }
    const t = setup({
      pages: [{ Items: [], LastEvaluatedKey: pageKey }, { Items: [] }],
    })
    const timeLeft = () => (t.scans.length >= 1 ? STOP_MARGIN_MS - 1 : PLENTY())
    const result = await runCleanup(t.deps, NOW, timeLeft)
    expect(t.scans).toHaveLength(1)
    expect(t.puts).toEqual([
      { pk: 'JOB#cleanup', sk: 'STATE', cursor: pageKey, startedOn: '2026-12-03', processed: 0 },
    ])
    expect(result.finished).toBe(false)
  })

  it('saves no cursor when the pass finishes', async () => {
    const t = setup({
      pages: [{ Items: [], LastEvaluatedKey: { pk: 'A', sk: 'B' } }, { Items: [] }],
    })
    await runCleanup(t.deps, NOW, PLENTY)
    expect(t.scans).toHaveLength(2)
    expect(t.puts.at(-1)).toEqual({
      pk: 'JOB#cleanup',
      sk: 'STATE',
      startedOn: '2026-12-03',
      processed: 0,
    })
  })
})
