import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { GetCommand, ScanCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocCommand, DocOutput } from '../functions/app/dynamo.js'
import { parseBackfillArgs, runBackfill } from '../scripts/backfill-member-addr.js'
import { addressDigest } from '../src/shared/address-key.js'

const KEY = 'test-key'
const digest = (emailNorm: string) => addressDigest(KEY, emailNorm)
const profile = (sub: string, more: Record<string, unknown> = {}) => ({
  pk: `MEMBER#${sub}`,
  sk: 'PROFILE',
  googleSub: sub,
  emailNorm: `${sub}@x.test`,
  ...more,
})

function setup(members: Record<string, unknown>[], addrs: Record<string, unknown>, fail = false) {
  const lines: string[] = []
  const send = vi.fn((command: DocCommand): Promise<DocOutput> => {
    if (command instanceof ScanCommand) return Promise.resolve({ Items: members })
    if (command instanceof GetCommand) {
      const pk = String(command.input.Key?.pk)
      const item = addrs[pk.slice('ADDR#'.length)]
      return Promise.resolve(item ? { Item: item as Record<string, unknown> } : {})
    }
    if (command instanceof TransactWriteCommand && fail) {
      return Promise.reject(
        new TransactionCanceledException({
          message: 'x',
          $metadata: {},
          CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }],
        }),
      )
    }
    return Promise.resolve({})
  })
  const run = (apply: boolean) =>
    runBackfill({
      send,
      tableName: 'data',
      loadAddressKey: () => Promise.resolve(KEY),
      apply,
      log: (line) => lines.push(line),
    })
  return { send, run, lines }
}

const writes = (send: ReturnType<typeof setup>['send']) =>
  send.mock.calls.map((call) => call[0]).filter((c) => c instanceof TransactWriteCommand)

describe('parseBackfillArgs', () => {
  it('is a dry run unless --apply is given', () => {
    expect(parseBackfillArgs([])).toEqual({ apply: false })
    expect(parseBackfillArgs(['--apply'])).toEqual({ apply: true })
    expect(() => parseBackfillArgs(['--x'])).toThrow('Usage: pnpm run backfill:member-addr')
  })
})

describe('runBackfill', () => {
  it('reads only member profiles, consistently', async () => {
    const { send, run } = setup([], {})
    await run(false)
    const scan = send.mock.calls[0]![0] as ScanCommand
    expect(scan.input).toMatchObject({
      TableName: 'data',
      ConsistentRead: true,
      FilterExpression: 'sk = :profile AND begins_with(pk, :member)',
      ExpressionAttributeValues: { ':profile': 'PROFILE', ':member': 'MEMBER#' },
    })
  })

  it('writes nothing in a dry run and reports what it would mark', async () => {
    const { send, run, lines } = setup([profile('1'), profile('2')], {})
    const counts = await run(false)
    expect(counts).toEqual({ members: 2, done: 0, marked: 2, shared: 0, conflicts: 0 })
    expect(writes(send)).toHaveLength(0)
    expect(lines.join('\n')).toContain('Dry run')
  })

  it('marks each member that needs it in one transaction, skipping finished ones', async () => {
    const done = profile('1', { addr: digest('1@x.test') })
    const half = profile('2', { addr: digest('2@x.test') })
    const fresh = profile('3')
    const { send, run } = setup([done, half, fresh], {
      [digest('1@x.test')]: { memberSub: '1' },
      [digest('2@x.test')]: { memoryUntil: 5 },
    })
    expect(await run(true)).toEqual({ members: 3, done: 1, marked: 2, shared: 0, conflicts: 0 })
    const [first] = writes(send)
    expect(first!.input.TransactItems).toEqual([
      {
        Update: {
          TableName: 'data',
          Key: { pk: 'MEMBER#2', sk: 'PROFILE' },
          UpdateExpression: 'SET addr = :d',
          ConditionExpression: 'attribute_exists(pk) AND (attribute_not_exists(addr) OR addr = :d)',
          ExpressionAttributeValues: { ':d': digest('2@x.test') },
        },
      },
      {
        Update: {
          TableName: 'data',
          Key: { pk: `ADDR#${digest('2@x.test')}`, sk: 'ADDR' },
          UpdateExpression:
            'SET memberSub = :sub REMOVE #ttl, liveInvite, liveInviteUntil, memoryUntil',
          ConditionExpression: 'attribute_not_exists(memberSub) OR memberSub = :sub',
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: { ':sub': '2' },
        },
      },
    ])
    expect(writes(send)).toHaveLength(2)
  })

  it('reports an address that already belongs to another member and leaves it alone', async () => {
    const { send, run, lines } = setup([profile('2')], { [digest('2@x.test')]: { memberSub: '1' } })
    expect(await run(true)).toEqual({ members: 1, done: 0, marked: 0, shared: 1, conflicts: 0 })
    expect(writes(send)).toHaveLength(0)
    expect(lines.join('\n')).toContain('already belongs to another member')
  })

  it('counts a member that changed meanwhile as a conflict and carries on', async () => {
    const { run, lines } = setup([profile('1'), profile('2')], {}, true)
    expect(await run(true)).toEqual({ members: 2, done: 0, marked: 0, shared: 0, conflicts: 2 })
    expect(lines.join('\n')).toContain('run pnpm run backfill:member-addr --apply again')
  })
})
