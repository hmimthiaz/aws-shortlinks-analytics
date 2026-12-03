import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import { GetCommand, ScanCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DocCommand, DocOutput } from '../functions/app/dynamo.js'
import { previewEntry, reenableEntry, sweepEntry, type JobDeps } from '../functions/jobs/sweep.js'
import type { BlocklistEntry, BlocklistStore } from '../src/check/blocklist.js'

const ENTRY_ID = 'abcdefghijkl'
const OTHER_ID = 'mnopqrstuvwx'
const NOW_MS = Date.parse('2026-12-03T10:00:00.000Z')
const NOW = '2026-12-03T10:00:00.000Z'
const NOTICE = 'This link was disabled because its address is on the example.com blocklist.'
const conflict = () => new ConditionalCheckFailedException({ message: 'failed', $metadata: {} })
const cancelled = (codes: string[]) =>
  new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  })

const ENTRY: BlocklistEntry = {
  entryId: ENTRY_ID,
  kind: 'domain',
  value: 'evil.test',
  type: 'phishing',
  reason: 'r',
  addedBy: 'u',
  createdAt: NOW,
  state: 'active',
}

const LINK_A = {
  pk: 'LINK#a',
  sk: 'LINK',
  code: 'a',
  status: 'active',
  destination: 'https://x.evil.test/',
}
const LINK_B = {
  pk: 'LINK#b',
  sk: 'LINK',
  code: 'b',
  status: 'active',
  destination: 'https://ok.test/',
  redirectChain: ['evil.test/p'],
}
const LINK_C = {
  pk: 'LINK#c',
  sk: 'LINK',
  code: 'c',
  status: 'disabled',
  destination: 'https://evil.test/',
  safetyDisabled: { source: 'blocklist', entryId: OTHER_ID, at: NOW, notice: NOTICE },
}
const PAGE_KEY = { pk: 'LINK#b', sk: 'LINK' }

interface Fake {
  scans: Record<string, unknown>[]
  updates: Record<string, unknown>[]
  gets: Record<string, unknown>[]
  transacts: Record<string, unknown>[]
}

type Handlers = {
  scan?: (input: Record<string, unknown>) => DocOutput
  update?: (input: Record<string, unknown>) => DocOutput
  get?: (input: Record<string, unknown>) => DocOutput
  transact?: (input: Record<string, unknown>) => DocOutput
}

function fakeSend(handlers: Handlers) {
  const fake: Fake = { scans: [], updates: [], gets: [], transacts: [] }
  const route = (command: DocCommand): DocOutput => {
    const input = command.input as Record<string, unknown>
    if (command instanceof ScanCommand) {
      fake.scans.push(input)
      return handlers.scan?.(input) ?? {}
    }
    if (command instanceof UpdateCommand) {
      fake.updates.push(input)
      return handlers.update?.(input) ?? {}
    }
    if (command instanceof GetCommand) {
      fake.gets.push(input)
      return handlers.get?.(input) ?? {}
    }
    if (command instanceof TransactWriteCommand) {
      fake.transacts.push(input)
      return handlers.transact?.(input) ?? {}
    }
    throw new Error('unexpected command')
  }
  const send = vi.fn((command: DocCommand) => Promise.resolve().then(() => route(command)))
  return { send, fake }
}

function fakeStore(entry: BlocklistEntry | undefined, entries: BlocklistEntry[] = []) {
  return {
    list: vi.fn(() => Promise.resolve(entries)),
    get: vi.fn(() => Promise.resolve(entry)),
    draft: vi.fn(),
    activate: vi.fn(),
    remove: vi.fn(),
    setPreviewCount: vi.fn(() => Promise.resolve(undefined)),
    saveSweep: vi.fn(() => Promise.resolve(true)),
    finishSweep: vi.fn(() => Promise.resolve(undefined)),
  } satisfies BlocklistStore
}

function deps(send: JobDeps['send'], blocklist: BlocklistStore): JobDeps {
  return {
    tableName: 'T',
    send,
    blocklist,
    domain: 'example.com',
    limits: { blocklistCacheSeconds: 60, maxRedirectHops: 5 },
    now: () => NOW_MS,
    sleep: vi.fn(() => Promise.resolve(undefined)),
  }
}

// Two pages: [a, b] then [c].
function twoPages(input: Record<string, unknown>): DocOutput {
  return input.ExclusiveStartKey
    ? { Items: [LINK_C] }
    : { Items: [LINK_A, LINK_B], LastEvaluatedKey: PAGE_KEY }
}

const cursorOf = (key: Record<string, unknown>) =>
  Buffer.from(JSON.stringify(key)).toString('base64url')

const LINK_SCAN = {
  TableName: 'T',
  FilterExpression: 'sk = :link AND #s <> :removed',
  ExpressionAttributeNames: { '#s': 'status' },
  ExpressionAttributeValues: { ':link': 'LINK', ':removed': 'removed' },
}

function disableInput(code: string, destination: string, chain?: string[]) {
  return {
    TransactItems: [
      {
        Update: {
          TableName: 'T',
          Key: { pk: `LINK#${code}`, sk: 'LINK' },
          UpdateExpression: 'SET safetyDisabled = :hold, #s = :disabled, updatedAt = :now',
          ConditionExpression:
            'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(safetyDisabled)' +
            ' AND destination = :seen AND ' +
            (chain ? 'redirectChain = :chain' : 'attribute_not_exists(redirectChain)'),
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: {
            ':hold': { source: 'blocklist', entryId: ENTRY_ID, at: NOW, notice: NOTICE },
            ':disabled': 'disabled',
            ':removed': 'removed',
            ':now': NOW,
            ':seen': destination,
            ...(chain ? { ':chain': chain } : {}),
          },
        },
      },
      {
        ConditionCheck: {
          TableName: 'T',
          Key: { pk: 'BLOCKLIST', sk: `ENTRY#${ENTRY_ID}` },
          ConditionExpression: '#state = :active',
          ExpressionAttributeNames: { '#state': 'state' },
          ExpressionAttributeValues: { ':active': 'active' },
        },
      },
    ],
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('previewEntry', () => {
  it('counts matching links without a safety hold', async () => {
    const { send, fake } = fakeSend({ scan: twoPages })
    const store = fakeStore(ENTRY)
    expect(await previewEntry(deps(send, store), ENTRY_ID)).toEqual({ count: 2 })
    expect(store.setPreviewCount).toHaveBeenCalledWith(ENTRY_ID, 2)
    expect(fake.scans).toEqual([LINK_SCAN, { ...LINK_SCAN, ExclusiveStartKey: PAGE_KEY }])
    expect(fake.updates).toEqual([])
  })

  it('returns undefined for a missing entry', async () => {
    const { send, fake } = fakeSend({ scan: twoPages })
    const store = fakeStore(undefined)
    expect(await previewEntry(deps(send, store), ENTRY_ID)).toBeUndefined()
    expect(fake.scans).toEqual([])
    expect(store.setPreviewCount).not.toHaveBeenCalled()
  })
})

describe('sweepEntry', () => {
  it('disables matching links in two passes with a cache wait between', async () => {
    const { send, fake } = fakeSend({ scan: twoPages })
    const store = fakeStore(ENTRY)
    const d = deps(send, store)
    expect(await sweepEntry(d, ENTRY_ID)).toEqual({ disabled: 4 })

    expect(fake.transacts).toEqual([
      disableInput('a', LINK_A.destination),
      disableInput('b', LINK_B.destination, LINK_B.redirectChain),
      disableInput('a', LINK_A.destination),
      disableInput('b', LINK_B.destination, LINK_B.redirectChain),
    ])
    expect(fake.scans).toEqual([
      LINK_SCAN,
      { ...LINK_SCAN, ExclusiveStartKey: PAGE_KEY },
      LINK_SCAN,
      { ...LINK_SCAN, ExclusiveStartKey: PAGE_KEY },
    ])
    expect(store.saveSweep.mock.calls).toEqual([
      [ENTRY_ID, { cursor: cursorOf(PAGE_KEY), disabledCount: 2 }],
      [ENTRY_ID, { disabledCount: 2 }],
      [ENTRY_ID, { cursor: cursorOf(PAGE_KEY), disabledCount: 4 }],
      [ENTRY_ID, { disabledCount: 4 }],
    ])
    expect(d.sleep).toHaveBeenCalledTimes(1)
    expect(d.sleep).toHaveBeenCalledWith(60000)
    expect(store.finishSweep).toHaveBeenCalledWith(ENTRY_ID, NOW, 4)
  })

  it('resumes from the stored cursor and count, and skips conflicts', async () => {
    const { send, fake } = fakeSend({
      scan: twoPages,
      transact: () => {
        throw cancelled(['ConditionalCheckFailed', 'None'])
      },
    })
    const store = fakeStore({ ...ENTRY, sweepCursor: cursorOf(PAGE_KEY), disabledCount: 7 })
    expect(await sweepEntry(deps(send, store), ENTRY_ID)).toEqual({ disabled: 7 })
    expect(fake.scans[0]).toEqual({ ...LINK_SCAN, ExclusiveStartKey: PAGE_KEY })
    expect(fake.scans).toHaveLength(3)
    expect(fake.transacts).toHaveLength(2)
    expect(store.finishSweep).toHaveBeenCalledWith(ENTRY_ID, NOW, 7)
  })

  it('skips a link on a transaction conflict and keeps sweeping', async () => {
    const { send, fake } = fakeSend({
      scan: twoPages,
      transact: () => {
        throw cancelled(['TransactionConflict', 'None'])
      },
    })
    const store = fakeStore(ENTRY)
    expect(await sweepEntry(deps(send, store), ENTRY_ID)).toEqual({ disabled: 0 })
    expect(fake.transacts).toHaveLength(4)
    expect(store.finishSweep).toHaveBeenCalledWith(ENTRY_ID, NOW, 0)
  })

  it('stops at once when the entry is no longer active', async () => {
    const { send, fake } = fakeSend({
      scan: twoPages,
      transact: () => {
        throw cancelled(['None', 'ConditionalCheckFailed'])
      },
    })
    const store = fakeStore(ENTRY)
    const d = deps(send, store)
    expect(await sweepEntry(d, ENTRY_ID)).toEqual({ disabled: 0 })
    expect(fake.transacts).toHaveLength(1)
    expect(store.saveSweep).not.toHaveBeenCalled()
    expect(d.sleep).not.toHaveBeenCalled()
    expect(store.finishSweep).not.toHaveBeenCalled()
  })

  it('stops before the wait when the entry is removed', async () => {
    const { send, fake } = fakeSend({ scan: twoPages })
    const store = fakeStore(ENTRY)
    store.saveSweep.mockResolvedValue(false)
    const d = deps(send, store)
    expect(await sweepEntry(d, ENTRY_ID)).toEqual({ disabled: 2 })
    expect(fake.scans).toHaveLength(1)
    expect(d.sleep).not.toHaveBeenCalled()
    expect(store.finishSweep).not.toHaveBeenCalled()
  })

  it.each([
    ['in preview', { ...ENTRY, state: 'preview' as const }],
    ['already swept', { ...ENTRY, sweptAt: NOW }],
    ['missing', undefined],
  ])('does nothing when the entry is %s', async (_, entry) => {
    const { send, fake } = fakeSend({ scan: twoPages })
    const store = fakeStore(entry)
    expect(await sweepEntry(deps(send, store), ENTRY_ID)).toBeUndefined()
    expect(fake.scans).toEqual([])
  })
})

describe('reenableEntry', () => {
  const held = { source: 'blocklist', entryId: ENTRY_ID, at: NOW, notice: NOTICE }
  const HELD_SCAN = {
    TableName: 'T',
    FilterExpression:
      'sk = :link AND safetyDisabled.#src = :blocklist AND safetyDisabled.entryId = :entryId',
    ExpressionAttributeNames: { '#src': 'source' },
    ExpressionAttributeValues: { ':link': 'LINK', ':blocklist': 'blocklist', ':entryId': ENTRY_ID },
  }
  const removedEntry = { ...ENTRY, state: 'removed' as const }

  it('restores the owner-disabled status and guards each flag', async () => {
    const item = {
      code: 'a',
      status: 'disabled',
      destination: 'https://x.evil.test/',
      ownerDisabled: true,
      safetyDisabled: held,
    }
    const { send, fake } = fakeSend({ scan: () => ({ Items: [item] }) })
    const store = fakeStore(undefined, [removedEntry])
    expect(await reenableEntry(deps(send, store), ENTRY_ID)).toEqual({ reenabled: 1, moved: 0 })
    expect(fake.scans).toEqual([HELD_SCAN])
    expect(fake.updates).toEqual([
      {
        TableName: 'T',
        Key: { pk: 'LINK#a', sk: 'LINK' },
        UpdateExpression: 'SET #s = :status, updatedAt = :now REMOVE safetyDisabled',
        ConditionExpression:
          '#s <> :removed AND safetyDisabled.entryId = :entryId AND attribute_exists(ownerDisabled) AND attribute_not_exists(adminDisabled) AND attribute_not_exists(deletedAt) AND attribute_not_exists(purging)',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: {
          ':status': 'disabled',
          ':now': NOW,
          ':removed': 'removed',
          ':entryId': ENTRY_ID,
        },
      },
    ])
  })

  it('makes a link with no other flags active', async () => {
    const item = {
      code: 'b',
      status: 'disabled',
      destination: 'https://x.evil.test/',
      safetyDisabled: held,
    }
    const { send, fake } = fakeSend({ scan: () => ({ Items: [item] }) })
    const store = fakeStore(undefined, [])
    expect(await reenableEntry(deps(send, store), ENTRY_ID)).toEqual({ reenabled: 1, moved: 0 })
    const values = fake.updates[0]!.ExpressionAttributeValues as Record<string, unknown>
    expect(values[':status']).toBe('active')
  })

  it('re-reads once on conflict, then skips with a warning', async () => {
    const item = {
      code: 'a',
      status: 'disabled',
      destination: 'https://x.evil.test/',
      safetyDisabled: held,
    }
    const { send, fake } = fakeSend({
      scan: () => ({ Items: [item] }),
      update: () => {
        throw conflict()
      },
      get: () => ({ Item: item }),
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const store = fakeStore(undefined, [])
    expect(await reenableEntry(deps(send, store), ENTRY_ID)).toEqual({ reenabled: 0, moved: 0 })
    expect(fake.gets).toEqual([
      { TableName: 'T', Key: { pk: 'LINK#a', sk: 'LINK' }, ConsistentRead: true },
    ])
    expect(fake.updates).toHaveLength(2)
    expect(warn).toHaveBeenCalledWith('Re-enable skipped', { code: 'a' })
  })

  it('moves the hold to another active entry instead of clearing it', async () => {
    const other: BlocklistEntry = { ...ENTRY, entryId: OTHER_ID }
    const item = {
      code: 'a',
      status: 'disabled',
      destination: 'https://x.evil.test/',
      safetyDisabled: held,
    }
    const { send, fake } = fakeSend({ scan: () => ({ Items: [item] }) })
    const store = fakeStore(undefined, [removedEntry, other])
    expect(await reenableEntry(deps(send, store), ENTRY_ID)).toEqual({ reenabled: 0, moved: 1 })
    expect(fake.updates).toEqual([
      {
        TableName: 'T',
        Key: { pk: 'LINK#a', sk: 'LINK' },
        UpdateExpression: 'SET safetyDisabled = :hold, updatedAt = :now',
        ConditionExpression: '#s <> :removed AND safetyDisabled.entryId = :entryId',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: {
          ':hold': { source: 'blocklist', entryId: OTHER_ID, at: NOW, notice: NOTICE },
          ':now': NOW,
          ':removed': 'removed',
          ':entryId': ENTRY_ID,
        },
      },
    ])
    expect(store.list).toHaveBeenCalledTimes(1)
  })

  it('loads the blocklist fresh for every link', async () => {
    const items = [
      { code: 'a', status: 'disabled', destination: 'https://x.evil.test/', safetyDisabled: held },
      { code: 'b', status: 'disabled', destination: 'https://x.evil.test/', safetyDisabled: held },
    ]
    const { send } = fakeSend({ scan: () => ({ Items: items }) })
    const store = fakeStore(undefined, [])
    expect(await reenableEntry(deps(send, store), ENTRY_ID)).toEqual({ reenabled: 2, moved: 0 })
    expect(store.list).toHaveBeenCalledTimes(2)
  })
})
