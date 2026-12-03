import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, QueryCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocCommand, DocOutput } from '../functions/app/dynamo.js'
import { parseBackfillArgs, runBackfill } from '../scripts/backfill-search.js'

type Item = Record<string, unknown>

const CREATED = '2026-01-01T00:00:00.000Z'
const link = (more: Item = {}): Item => ({
  pk: 'LINK#abc',
  sk: 'LINK',
  code: 'abc',
  status: 'active',
  destination: 'https://Example.test/Page',
  createdAt: CREATED,
  ...more,
})
const linkDone = {
  search: 'abc https://example.test/page',
  gsi2pk: 'LINK',
  gsi2sk: `${CREATED}#abc`,
}
const member: Item = {
  pk: 'MEMBER#1',
  sk: 'PROFILE',
  googleSub: '1',
  email: 'A@x.test',
  name: 'Ann',
}
const block: Item = {
  pk: 'BLOCK#SUB#2',
  sk: 'BLOCK',
  googleSub: '2',
  reason: 'Spam',
  createdAt: CREATED,
}
const invite: Item = { pk: 'INVITE#i1', sk: 'INVITE', email: 'b@x.test' }
const doneRequest: Item = {
  pk: 'REQUEST#3',
  sk: 'REQUEST',
  googleSub: '3',
  email: 'c@x.test',
  reason: 'hi',
  search: 'c@x.test 3 hi',
}
const day = (clicks: number) => ({ clicks })

function setup(items: Item[], stats: Record<string, Item[][]> = {}, fail = false) {
  const lines: string[] = []
  const byPk = new Map(items.map((item) => [String(item.pk), item]))
  const send = vi.fn((command: DocCommand): Promise<DocOutput> => {
    if (command instanceof ScanCommand) return Promise.resolve({ Items: items })
    if (command instanceof GetCommand) {
      const item = byPk.get(String(command.input.Key?.pk))
      return Promise.resolve(item ? { Item: item } : {})
    }
    if (command instanceof QueryCommand) {
      const pages = stats[String(command.input.ExpressionAttributeValues?.[':pk'])] ?? [[]]
      const index = Number(command.input.ExclusiveStartKey?.page ?? 0)
      const next = index + 1 < pages.length ? { LastEvaluatedKey: { page: index + 1 } } : {}
      return Promise.resolve({ Items: pages[index], ...next })
    }
    if (command instanceof UpdateCommand && fail) {
      return Promise.reject(new ConditionalCheckFailedException({ message: 'x', $metadata: {} }))
    }
    return Promise.resolve({})
  })
  const run = (apply: boolean) =>
    runBackfill({
      send,
      tableName: 'data',
      statsTableName: 'stats',
      apply,
      log: (l) => lines.push(l),
    })
  return { send, run, lines }
}

const sent = <T>(send: ReturnType<typeof setup>['send'], type: new (...args: never[]) => T) =>
  send.mock.calls.map((call) => call[0]).filter((c): c is DocCommand & T => c instanceof type)
const updates = (send: ReturnType<typeof setup>['send']) =>
  sent(send, UpdateCommand).map((c) => c.input)

describe('parseBackfillArgs', () => {
  it('is a dry run unless --apply is given', () => {
    expect(parseBackfillArgs([])).toEqual({ apply: false })
    expect(parseBackfillArgs(['--apply'])).toEqual({ apply: true })
    expect(() => parseBackfillArgs(['--x'])).toThrow('Usage: pnpm run backfill:search')
  })
})

describe('runBackfill', () => {
  const table = [link(), member, block, invite, doneRequest, { pk: 'ADDR#x', sk: 'ADDR' }]
  const stats = { 'LINK#abc': [[day(3), day(4)]] }

  it('writes nothing in a dry run and reports what it would update', async () => {
    const { send, run, lines } = setup(table, stats)
    const counts = await run(false)
    expect(updates(send)).toHaveLength(0)
    expect(counts.conflicts).toBe(0)
    expect(lines).toEqual([
      'Dry run: nothing written. Run pnpm run backfill:search --apply to write.',
      'links 1  members 1  requests 1  blocks 1  invites 1  already done 1  to update 4  conflicts 0',
    ])
    expect(sent(send, ScanCommand)[0]!.input.ConsistentRead).toBe(true)
    expect(sent(send, GetCommand)[0]!.input).toMatchObject({
      Key: { pk: 'LINK#abc', sk: 'LINK' },
      ConsistentRead: true,
    })
    expect(sent(send, QueryCommand)).toHaveLength(0)
  })

  it('applies one update per stale item, conditioned on what was read', async () => {
    const { send, run, lines } = setup(table, stats)
    await run(true)
    expect(lines).toEqual([
      'links 1  members 1  requests 1  blocks 1  invites 1  already done 1  updated 4  conflicts 0',
    ])
    expect(sent(send, QueryCommand)[0]!.input).toMatchObject({
      TableName: 'stats',
      ConsistentRead: true,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :day)',
      ExpressionAttributeValues: { ':pk': 'LINK#abc', ':day': 'DAY#' },
    })
    const [linkUpdate, memberUpdate, blockUpdate, inviteUpdate, extra] = updates(send)
    expect(extra).toBeUndefined()
    expect(linkUpdate).toEqual({
      TableName: 'data',
      Key: { pk: 'LINK#abc', sk: 'LINK' },
      UpdateExpression: 'SET #search = :search, gsi2pk = :gsi2pk, gsi2sk = :gsi2sk, clicks = :sum',
      ConditionExpression:
        'attribute_exists(pk) AND destination = :d AND attribute_not_exists(clicks)',
      ExpressionAttributeNames: { '#search': 'search' },
      ExpressionAttributeValues: {
        ':search': linkDone.search,
        ':gsi2pk': 'LINK',
        ':gsi2sk': linkDone.gsi2sk,
        ':sum': 7,
        ':d': 'https://Example.test/Page',
      },
    })
    expect(memberUpdate).toEqual({
      TableName: 'data',
      Key: { pk: 'MEMBER#1', sk: 'PROFILE' },
      UpdateExpression: 'SET #search = :search, nameSearch = :nameSearch',
      ConditionExpression:
        'attribute_exists(pk) AND #email = :email AND #googleSub = :googleSub AND #name = :name',
      ExpressionAttributeNames: {
        '#search': 'search',
        '#email': 'email',
        '#googleSub': 'googleSub',
        '#name': 'name',
      },
      ExpressionAttributeValues: {
        ':search': 'a@x.test 1',
        ':nameSearch': 'ann',
        ':email': 'A@x.test',
        ':googleSub': '1',
        ':name': 'Ann',
      },
    })
    expect(blockUpdate).toMatchObject({
      Key: { pk: 'BLOCK#SUB#2', sk: 'BLOCK' },
      UpdateExpression: 'SET #search = :search, gsi1pk = :gsi1pk, gsi1sk = :gsi1sk',
      ConditionExpression:
        'attribute_exists(pk) AND attribute_not_exists(#emailNorm) AND #googleSub = :googleSub AND #reason = :reason AND #createdAt = :createdAt',
      ExpressionAttributeValues: {
        ':search': '2 spam',
        ':gsi1pk': 'BLOCKS',
        ':gsi1sk': `${CREATED}#BLOCK#SUB#2`,
      },
    })
    expect(inviteUpdate).toMatchObject({
      Key: { pk: 'INVITE#i1', sk: 'INVITE' },
      UpdateExpression: 'SET #search = :search',
      ConditionExpression:
        'attribute_exists(pk) AND attribute_not_exists(#sentTo) AND #email = :email',
      ExpressionAttributeValues: { ':search': 'b@x.test', ':email': 'b@x.test' },
    })
  })

  it('counts a link done when it has clicks and its index fields match, without reading stats', async () => {
    const { send, run } = setup([link({ ...linkDone, clicks: 5 })], stats)
    const counts = await run(true)
    expect(counts).toMatchObject({ links: 1, done: 1, updated: 0 })
    expect(updates(send)).toHaveLength(0)
    expect(sent(send, QueryCommand)).toHaveLength(0)
  })

  it('fixes the index fields of a link with clicks but never changes its clicks', async () => {
    const { send, run } = setup([link({ clicks: 5 })], stats)
    const counts = await run(true)
    expect(counts).toMatchObject({ links: 1, updated: 1 })
    expect(sent(send, QueryCommand)).toHaveLength(0)
    const input = updates(send)[0]!
    expect(input).toMatchObject({
      UpdateExpression: 'SET #search = :search, gsi2pk = :gsi2pk, gsi2sk = :gsi2sk',
      ConditionExpression: 'attribute_exists(pk) AND destination = :d',
    })
    expect(input.ExpressionAttributeValues).not.toHaveProperty(':sum')
  })

  it('sums the day totals across stats pages', async () => {
    const { send, run } = setup([link()], { 'LINK#abc': [[day(3)], [day(4), { other: 1 }]] })
    await run(true)
    expect(sent(send, QueryCommand)).toHaveLength(2)
    expect(sent(send, QueryCommand)[1]!.input.ExclusiveStartKey).toEqual({ page: 1 })
    expect(updates(send)[0]!.ExpressionAttributeValues).toMatchObject({ ':sum': 7 })
  })

  it('counts a conditional failure as a conflict and carries on', async () => {
    const { run, lines } = setup([member, invite], {}, true)
    const counts = await run(true)
    expect(counts).toMatchObject({ members: 1, invites: 1, updated: 0, conflicts: 2 })
    expect(lines).toContain(
      'Some items changed while this ran; run pnpm run backfill:search --apply again.',
    )
  })

  it('removes a stored nameSearch from a member without a name', async () => {
    const nameless = {
      pk: 'MEMBER#1',
      sk: 'PROFILE',
      googleSub: '1',
      email: 'a@x.test',
      search: 'a@x.test 1',
      nameSearch: 'old',
    }
    const { send, run } = setup([nameless])
    await run(true)
    expect(updates(send)[0]).toMatchObject({
      UpdateExpression: 'SET #search = :search REMOVE nameSearch',
      ConditionExpression:
        'attribute_exists(pk) AND #email = :email AND #googleSub = :googleSub AND attribute_not_exists(#name)',
    })
  })

  it('resets a removed link to its code, drops its clicks and reads no stats', async () => {
    const removed = link({
      status: 'removed',
      destination: undefined,
      ...linkDone,
      clicks: 5,
    })
    const { send, run } = setup([removed], stats)
    await run(true)
    expect(sent(send, QueryCommand)).toHaveLength(0)
    expect(updates(send)).toEqual([
      {
        TableName: 'data',
        Key: { pk: 'LINK#abc', sk: 'LINK' },
        UpdateExpression: 'SET #search = :search, gsi2pk = :gsi2pk, gsi2sk = :gsi2sk REMOVE clicks',
        ConditionExpression: '#s = :removed',
        ExpressionAttributeNames: { '#search': 'search', '#s': 'status' },
        ExpressionAttributeValues: {
          ':search': 'abc',
          ':gsi2pk': 'LINK',
          ':gsi2sk': linkDone.gsi2sk,
          ':removed': 'removed',
        },
      },
    ])
  })

  it('removes the search text of an invite that keeps no address', async () => {
    const accepted = { pk: 'INVITE#i2', sk: 'INVITE', search: 'old@x.test' }
    const { send, run } = setup([accepted])
    await run(true)
    expect(updates(send)).toEqual([
      {
        TableName: 'data',
        Key: { pk: 'INVITE#i2', sk: 'INVITE' },
        UpdateExpression: 'REMOVE #search',
        ConditionExpression:
          'attribute_exists(pk) AND attribute_not_exists(#sentTo) AND attribute_not_exists(#email)',
        ExpressionAttributeNames: { '#search': 'search', '#sentTo': 'sentTo', '#email': 'email' },
      },
    ])
  })

  it('leaves an invite that keeps no address and no search text alone', async () => {
    const { send, run } = setup([{ pk: 'INVITE#i3', sk: 'INVITE' }])
    expect(await run(true)).toMatchObject({ invites: 1, done: 1, updated: 0 })
    expect(updates(send)).toHaveLength(0)
  })
})
