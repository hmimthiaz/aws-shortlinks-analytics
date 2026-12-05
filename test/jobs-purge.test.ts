import {
  AdminDeleteUserCommand,
  UserNotFoundException,
} from '@aws-sdk/client-cognito-identity-provider'
import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import {
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocCommand, DocOutput } from '../functions/app/dynamo.js'
import type { CognitoCommand } from '../functions/jobs/cleanup.js'
import { createPurger } from '../functions/jobs/purge.js'
import { DAY_MS } from '../src/shared/time.js'

const NOW = Date.parse('2026-12-03T10:00:00.000Z')
const TABLE = 'shortlinks-example-com-data'
const STATS = 'shortlinks-example-com-stats'
const RECOVERY_DAYS = 7
const TOMBSTONE =
  'SET #s = :removed, updatedAt = :nowIso, #search = :search REMOVE destination, ownerId, ownerDisabled, ' +
  'adminDisabled, safetyDisabled, deletedAt, redirectChain, lastCheckedAt, lastClickedOn, ' +
  'destinationEditedAt, gsi1pk, gsi1sk, clicks'

type Input = Record<string, unknown>
interface Call {
  kind: string
  input: Input
}

interface Setup {
  statRows?: (code: string) => number
  member?: Input
  partition?: string[]
  ownedLinks?: string[]
  conflictOnMark?: boolean
  unprocessed?: number
  cognitoMissing?: boolean
  addrItem?: Input
  transactFails?: string[]
  profileConflict?: boolean
  grantIndex?: Input[]
  grantSlots?: string[]
}

const conflict = () => new ConditionalCheckFailedException({ message: 'no', $metadata: {} })

function setup(options: Setup = {}) {
  const calls: Call[] = []
  let unprocessedLeft = options.unprocessed ?? 0

  const route = (command: DocCommand): DocOutput => {
    const input = command.input as Input
    if (command instanceof UpdateCommand) {
      calls.push({ kind: 'update', input })
      if (options.conflictOnMark && input.UpdateExpression === 'SET purging = :true') {
        throw conflict()
      }
      return {}
    }
    if (command instanceof QueryCommand) {
      calls.push({ kind: 'query', input })
      const values = input.ExpressionAttributeValues as Record<string, string>
      const pk = values[':pk']!
      if (pk.startsWith('MCPGRANTS#')) return { Items: options.grantIndex ?? [] }
      if (':slot' in values) {
        return { Items: (options.grantSlots ?? []).map((grantId) => ({ grantId })) }
      }
      if (input.IndexName === 'gsi1') {
        return { Items: (options.ownedLinks ?? []).map((code) => ({ code })) }
      }
      if (pk.startsWith('MEMBER#')) {
        return { Items: (options.partition ?? []).map((sk) => ({ pk, sk })) }
      }
      const rows = options.statRows?.(pk.slice('LINK#'.length)) ?? 2
      return {
        Items: Array.from({ length: rows }, (_, i) => ({ pk, sk: `DAY#2026-11-${i + 1}` })),
      }
    }
    if (command instanceof BatchWriteCommand) {
      calls.push({ kind: 'batch', input })
      const items = input.RequestItems as Record<string, unknown[]>
      if (unprocessedLeft > 0) {
        unprocessedLeft -= 1
        return { UnprocessedItems: items as Record<string, Input[]> }
      }
      return { UnprocessedItems: {} }
    }
    if (command instanceof GetCommand) {
      calls.push({ kind: 'get', input })
      if (String((input.Key as Input).pk).startsWith('ADDR#')) {
        return options.addrItem ? { Item: options.addrItem } : {}
      }
      return options.member ? { Item: options.member } : {}
    }
    if (command instanceof DeleteCommand) {
      calls.push({ kind: 'delete', input })
      if (options.profileConflict && (input.Key as Input).sk === 'PROFILE') throw conflict()
      return {}
    }
    if (command instanceof TransactWriteCommand) {
      calls.push({ kind: 'transact', input })
      if (options.transactFails) {
        throw new TransactionCanceledException({
          message: 'cancelled',
          $metadata: {},
          CancellationReasons: options.transactFails.map((Code) => ({ Code })),
        })
      }
      return {}
    }
    throw new Error('unexpected command')
  }
  const send = vi.fn((command: DocCommand) => Promise.resolve().then(() => route(command)))
  const cognitoSend = vi.fn((command: CognitoCommand) => {
    calls.push({ kind: 'cognito', input: { ...command.input } })
    if (!(command instanceof AdminDeleteUserCommand)) throw new Error('unexpected')
    if (options.cognitoMissing) {
      return Promise.reject(new UserNotFoundException({ message: 'gone', $metadata: {} }))
    }
    return Promise.resolve({})
  })
  const sleep = vi.fn(() => Promise.resolve())
  const purger = createPurger({
    table: TABLE,
    statsTable: STATS,
    send,
    cognitoSend,
    userPoolId: 'eu-west-1_TestPool',
    settings: {
      limits: {
        deletedLinkRecoveryDays: RECOVERY_DAYS,
        deletedAccountRecoveryDays: RECOVERY_DAYS,
      },
    },
    sleep,
  })
  return { purger, calls, sleep }
}

const batchKeys = (call: Call, table: string) =>
  (call.input.RequestItems as Record<string, { DeleteRequest: { Key: Input } }[]>)[table]!.map(
    (r) => r.DeleteRequest.Key,
  )

describe('purgeLink', () => {
  it('marks, tombstones, deletes stats and clears the mark in order', async () => {
    const { purger, calls } = setup()
    await purger.link('abc1234', NOW)
    expect(calls.map((c) => c.kind)).toEqual(['update', 'update', 'query', 'batch', 'update'])
    const [mark, tomb, query, batch, clear] = calls as [Call, Call, Call, Call, Call]
    expect(mark.input).toMatchObject({
      TableName: TABLE,
      Key: { pk: 'LINK#abc1234', sk: 'LINK' },
      UpdateExpression: 'SET purging = :true',
      ConditionExpression: 'attribute_exists(pk) AND (#s <> :removed OR attribute_exists(purging))',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':true': true, ':removed': 'removed' },
    })
    expect(tomb.input).toMatchObject({
      UpdateExpression: TOMBSTONE,
      ConditionExpression: 'attribute_exists(purging)',
      ExpressionAttributeValues: {
        ':removed': 'removed',
        ':nowIso': new Date(NOW).toISOString(),
        ':search': 'abc1234',
      },
    })
    expect(query.input).toMatchObject({
      TableName: STATS,
      KeyConditionExpression: 'pk = :pk',
      ProjectionExpression: 'pk, sk',
      ConsistentRead: true,
      ExpressionAttributeValues: { ':pk': 'LINK#abc1234' },
    })
    expect(batchKeys(batch, STATS)).toEqual([
      { pk: 'LINK#abc1234', sk: 'DAY#2026-11-1' },
      { pk: 'LINK#abc1234', sk: 'DAY#2026-11-2' },
    ])
    expect(clear.input).toMatchObject({
      UpdateExpression: 'REMOVE purging',
      ConditionExpression: 'attribute_exists(purging)',
    })
  })

  it('splits 26 stats rows into batches of 25 and 1', async () => {
    const { purger, calls } = setup({ statRows: () => 26 })
    await purger.link('abc1234', NOW)
    const batches = calls.filter((c) => c.kind === 'batch')
    expect(batches.map((b) => batchKeys(b, STATS).length)).toEqual([25, 1])
  })

  it('checks the scanned deletedAt and the recovery window on the link path', async () => {
    const seen = '2026-11-20T00:00:00.000Z'
    const { purger, calls } = setup()
    await purger.link('abc1234', NOW, seen)
    expect(calls[0]!.input).toMatchObject({
      ConditionExpression:
        'attribute_exists(purging) OR (#s <> :removed AND deletedAt = :seen AND deletedAt <= :cutoff)',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: {
        ':true': true,
        ':removed': 'removed',
        ':seen': seen,
        ':cutoff': new Date(NOW - RECOVERY_DAYS * DAY_MS).toISOString(),
      },
    })
    expect(calls).toHaveLength(5)
  })

  it('stops after a step 1 conflict (restored, missing or not yet due)', async () => {
    const { purger, calls } = setup({ conflictOnMark: true })
    await purger.link('abc1234', NOW, '2026-11-20T00:00:00.000Z')
    expect(calls).toHaveLength(1)
    const again = setup({ conflictOnMark: true })
    await again.purger.link('abc1234', NOW)
    expect(again.calls).toHaveLength(1)
  })

  it('runs every step again for a removed link still marked purging', async () => {
    const { purger, calls } = setup()
    await purger.link('abc1234', NOW, undefined)
    expect(calls.map((c) => c.kind)).toEqual(['update', 'update', 'query', 'batch', 'update'])
    expect(String(calls[0]!.input.ConditionExpression)).toContain('attribute_exists(purging)')
  })

  it('resends unprocessed deletes once', async () => {
    const { purger, calls, sleep } = setup({ unprocessed: 1 })
    await purger.link('abc1234', NOW)
    expect(calls.filter((c) => c.kind === 'batch')).toHaveLength(2)
    expect(sleep.mock.calls).toEqual([[100]])
    expect(calls.at(-1)!.input.UpdateExpression).toBe('REMOVE purging')
  })

  it('throws after bounded retries and leaves purging set', async () => {
    const { purger, calls, sleep } = setup({ unprocessed: 99 })
    await expect(purger.link('abc1234', NOW)).rejects.toThrow(/Unprocessed/)
    expect(calls.filter((c) => c.kind === 'batch')).toHaveLength(5)
    expect(sleep.mock.calls).toEqual([[100], [200], [400], [800]])
    expect(calls.some((c) => c.input.UpdateExpression === 'REMOVE purging')).toBe(false)
  })
})

describe('purgeAccount', () => {
  const partition = ['PROFILE', 'SLOT#00', 'DAY#2026-12-01']
  const DELETED_AT = new Date(NOW - (RECOVERY_DAYS + 1) * DAY_MS).toISOString()

  it('purges owned links, users and the member partition', async () => {
    const { purger, calls } = setup({
      member: {
        pk: 'MEMBER#333',
        sk: 'PROFILE',
        status: 'deleted',
        deletedAt: DELETED_AT,
        addr: 'dig',
      },
      ownedLinks: ['aaa1111', 'bbb2222'],
      partition,
    })
    await purger.account('333', ['u3'], NOW, DELETED_AT)
    const get = calls[0]!
    expect(get.kind).toBe('get')
    expect(get.input).toMatchObject({
      Key: { pk: 'MEMBER#333', sk: 'PROFILE' },
      ConsistentRead: true,
    })
    expect(calls[1]!.input).toMatchObject({
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk',
      ExpressionAttributeValues: { ':pk': 'OWNER#333' },
    })
    const marks = calls.filter((c) => c.input.UpdateExpression === 'SET purging = :true')
    expect(marks.map((c) => (c.input.Key as Input).pk)).toEqual(['LINK#aaa1111', 'LINK#bbb2222'])
    const tail = calls.slice(calls.findIndex((c) => c.kind === 'cognito'))
    expect(tail.map((c) => c.kind)).toEqual([
      'cognito',
      'query',
      'query',
      'query',
      'batch',
      'get',
      'transact',
      'delete',
    ])
    expect(tail[0]!.input).toEqual({ UserPoolId: 'eu-west-1_TestPool', Username: 'u3' })
    expect(batchKeys(tail[4]!, TABLE)).toEqual([
      { pk: 'MEMBER#333', sk: 'SLOT#00' },
      { pk: 'MEMBER#333', sk: 'DAY#2026-12-01' },
    ])
    expect(tail[7]!.input).toEqual({
      TableName: TABLE,
      Key: { pk: 'REQUEST#333', sk: 'REQUEST' },
    })
  })

  it('leaves a profile it did not read, and the request with it', async () => {
    const { purger, calls } = setup({ partition })
    await purger.account('333', ['u3'], NOW, DELETED_AT)
    expect(calls.map((c) => c.kind)).toEqual(['get', 'query', 'query', 'query', 'batch'])
  })

  describe('a member whose address is marked', () => {
    const member = { status: 'deleted', deletedAt: DELETED_AT, addr: 'dig' }
    const rejectedUntil = NOW + 10 * DAY_MS

    it('deletes the profile and frees the address in one transaction', async () => {
      const { purger, calls } = setup({
        member,
        partition,
        addrItem: { memberSub: '333', rejectedUntil },
      })
      await purger.account('333', ['u3'], NOW, DELETED_AT)
      const read = calls.filter((c) => c.kind === 'get').at(-1)!
      expect(read.input).toMatchObject({
        Key: { pk: 'ADDR#dig', sk: 'ADDR' },
        ConsistentRead: true,
      })
      const transact = calls.find((c) => c.kind === 'transact')!
      expect(transact.input.TransactItems).toEqual([
        {
          Delete: {
            TableName: TABLE,
            Key: { pk: 'MEMBER#333', sk: 'PROFILE' },
            ConditionExpression: '#s = :deleted AND deletedAt = :seen AND addr = :addr',
            ExpressionAttributeNames: { '#s': 'status' },
            ExpressionAttributeValues: {
              ':deleted': 'deleted',
              ':seen': DELETED_AT,
              ':addr': 'dig',
            },
          },
        },
        {
          Update: {
            TableName: TABLE,
            Key: { pk: 'ADDR#dig', sk: 'ADDR' },
            UpdateExpression: 'SET #ttl = :ttl REMOVE memberSub',
            ConditionExpression: 'memberSub = :sub',
            ExpressionAttributeNames: { '#ttl': 'ttl' },
            ExpressionAttributeValues: { ':sub': '333', ':ttl': Math.ceil(rejectedUntil / 1000) },
          },
        },
      ])
      expect(calls.at(-1)!.input.Key).toEqual({ pk: 'REQUEST#333', sk: 'REQUEST' })
    })

    it('lets the freed address expire now when it holds no rejection', async () => {
      const { purger, calls } = setup({ member, partition, addrItem: { memberSub: '333' } })
      await purger.account('333', ['u3'], NOW, DELETED_AT)
      const items = calls.find((c) => c.kind === 'transact')!.input.TransactItems as {
        Update?: { ExpressionAttributeValues: Input }
      }[]
      expect(items[1]!.Update!.ExpressionAttributeValues[':ttl']).toBe(Math.ceil(NOW / 1000))
    })

    it('still deletes the profile when the address no longer names the member', async () => {
      const { purger, calls } = setup({
        member,
        partition,
        transactFails: ['None', 'ConditionalCheckFailed'],
      })
      await purger.account('333', ['u3'], NOW, DELETED_AT)
      const retry = calls.filter((c) => c.kind === 'delete').at(-2)!
      expect(retry.input).toMatchObject({
        Key: { pk: 'MEMBER#333', sk: 'PROFILE' },
        ConditionExpression: '#s = :deleted AND deletedAt = :seen AND addr = :addr',
      })
      expect(calls.at(-1)!.input.Key).toEqual({ pk: 'REQUEST#333', sk: 'REQUEST' })
    })

    it('stops when the member was restored or changed meanwhile', async () => {
      const { purger, calls } = setup({
        member,
        partition,
        transactFails: ['ConditionalCheckFailed', 'None'],
      })
      await purger.account('333', ['u3'], NOW, DELETED_AT)
      expect(calls.at(-1)!.kind).toBe('transact')
    })
  })

  it('ignores users already gone from the pool', async () => {
    const { purger, calls } = setup({
      member: { status: 'deleted', deletedAt: DELETED_AT, addr: 'dig' },
      partition,
      cognitoMissing: true,
    })
    await purger.account('333', ['u3'], NOW, DELETED_AT)
    expect(calls.at(-1)!.input.Key).toEqual({ pk: 'REQUEST#333', sk: 'REQUEST' })
  })

  it('stops after the read when the member was restored', async () => {
    const { purger, calls } = setup({ member: { status: 'active' }, partition })
    await purger.account('333', ['u3'], NOW, DELETED_AT)
    expect(calls.map((c) => c.kind)).toEqual(['get'])
  })

  it('stops after the read when the account was deleted again since the scan', async () => {
    const later = new Date(NOW - DAY_MS).toISOString()
    const { purger, calls } = setup({ member: { status: 'deleted', deletedAt: later }, partition })
    await purger.account('333', ['u3'], NOW, DELETED_AT)
    expect(calls.map((c) => c.kind)).toEqual(['get'])
  })

  it('stops after the read when the scanned deletion is still in its recovery window', async () => {
    const recent = new Date(NOW - DAY_MS).toISOString()
    const { purger, calls } = setup({ member: { status: 'deleted', deletedAt: recent }, partition })
    await purger.account('333', ['u3'], NOW, recent)
    expect(calls.map((c) => c.kind)).toEqual(['get'])
  })

  it('only deletes the partition and request when the profile is gone', async () => {
    const { purger, calls } = setup({ partition: ['SLOT#00'] })
    await purger.account('333', ['u3'], NOW, DELETED_AT)
    expect(calls.map((c) => c.kind)).toEqual(['get', 'query', 'query', 'query', 'batch', 'delete'])
    expect(calls[5]!.input.Key).toEqual({ pk: 'REQUEST#333', sk: 'REQUEST' })
  })

  it('never deletes a BLOCK# key', async () => {
    const { purger, calls } = setup({
      member: { status: 'deleted', deletedAt: DELETED_AT, addr: 'dig' },
      ownedLinks: ['aaa1111'],
      partition,
    })
    await purger.account('333', ['u3'], NOW, DELETED_AT)
    const keys = calls.flatMap((c): Input[] => {
      if (c.kind === 'delete') return [c.input.Key as Input]
      if (c.kind === 'batch') {
        return Object.values(
          c.input.RequestItems as Record<string, { DeleteRequest: { Key: Input } }[]>,
        ).flatMap((rs) => rs.map((r) => r.DeleteRequest.Key))
      }
      return []
    })
    expect(keys.length).toBeGreaterThan(0)
    expect(keys.every((k) => !String(k.pk).startsWith('BLOCK#'))).toBe(true)
  })

  describe('connected-app grants', () => {
    const grantBatches = (calls: Call[]) =>
      calls.filter((c) => c.kind === 'batch').flatMap((c) => batchKeys(c, TABLE))

    it('deletes the grants listed by the gsi1 index', async () => {
      const { purger, calls } = setup({
        member: { status: 'deleted', deletedAt: DELETED_AT },
        grantIndex: [{ pk: 'MCPGRANT#g1', sk: 'GRANT' }],
      })
      await purger.account('42', [], NOW, DELETED_AT)
      const query = calls.find(
        (c) =>
          c.input.IndexName === 'gsi1' &&
          String((c.input.ExpressionAttributeValues as Input)[':pk']).startsWith('MCPGRANTS#'),
      )!
      expect(query.input).toMatchObject({
        IndexName: 'gsi1',
        ExpressionAttributeValues: { ':pk': 'MCPGRANTS#42' },
      })
      expect(grantBatches(calls)).toEqual([{ pk: 'MCPGRANT#g1', sk: 'GRANT' }])
    })

    it('reads the slots consistently and deletes each grant once', async () => {
      const { purger, calls } = setup({
        member: { status: 'deleted', deletedAt: DELETED_AT },
        grantSlots: ['g1', 'g2'],
        grantIndex: [{ pk: 'MCPGRANT#g1', sk: 'GRANT' }],
      })
      await purger.account('42', [], NOW, DELETED_AT)
      const slotQuery = calls.find((c) => c.kind === 'query' && 'ConsistentRead' in c.input)!
      expect(slotQuery.input).toMatchObject({
        ConsistentRead: true,
        ExpressionAttributeValues: { ':pk': 'MEMBER#42', ':slot': 'MCPSLOT#' },
      })
      expect(grantBatches(calls)).toEqual([
        { pk: 'MCPGRANT#g1', sk: 'GRANT' },
        { pk: 'MCPGRANT#g2', sk: 'GRANT' },
      ])
    })

    it('still looks for grants when the member item is already gone', async () => {
      const { purger, calls } = setup()
      await purger.account('42', [], NOW, DELETED_AT)
      expect(
        calls.some(
          (c) =>
            (c.input.ExpressionAttributeValues as Input | undefined)?.[':pk'] === 'MCPGRANTS#42',
        ),
      ).toBe(true)
    })
  })
})
