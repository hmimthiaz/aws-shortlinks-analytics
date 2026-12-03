import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocCommand, DocSend } from '../functions/app/dynamo.js'
import { linksToday, memberActivity } from '../functions/app/member-activity.js'

const NOW = Date.parse('2026-12-03T10:00:00Z')

type Input = Record<string, unknown> & {
  ExpressionAttributeValues?: Record<string, unknown>
  ExclusiveStartKey?: Record<string, unknown>
}

const OLD = '2026-11-01T00:00:00.000Z'
const NEW = '2026-12-01T00:00:00.000Z'
const LATER = NOW + 1000

const linkPages = [
  [
    { createdAt: NEW },
    { createdAt: OLD },
    { createdAt: NEW, deletedAt: NEW },
    { createdAt: OLD, safetyDisabled: NEW },
  ],
  [
    { createdAt: NEW, adminDisabled: NEW },
    { createdAt: OLD, adminDisabled: NEW, deletedAt: NEW },
  ],
]
const invitePages = [
  [
    { state: 'open', sentAt: NEW, expiresAt: LATER },
    { state: 'open', sentAt: OLD, expiresAt: NOW },
    { state: 'accepted', sentAt: OLD, expiresAt: NOW },
  ],
  [{ state: 'accepted', sentAt: NEW, expiresAt: LATER }],
]

function fakeSend(item?: Record<string, unknown>) {
  return vi.fn<DocSend>((command: DocCommand) => {
    if (command instanceof GetCommand) return Promise.resolve(item ? { Item: item } : {})
    const input = command.input as Input
    const pages = String(input.ExpressionAttributeValues?.[':pk']).startsWith('OWNER#')
      ? linkPages
      : invitePages
    const page = Number(input.ExclusiveStartKey?.page ?? 0)
    const next = page + 1 < pages.length ? { LastEvaluatedKey: { page: page + 1 } } : {}
    return Promise.resolve({ Items: pages[page], ...next })
  })
}

const deps = (send: DocSend, now = NOW, timeZone = 'UTC') => ({
  tableName: 't',
  send,
  timeZone,
  now: () => now,
})

async function run() {
  const send = fakeSend({ links: 6 })
  const result = await memberActivity(deps(send), 'sub1')
  const queries = send.mock.calls
    .map(([command]) => command)
    .filter((command) => command instanceof QueryCommand)
    .map((command) => command.input as Input)
  return { send, result, queries }
}

describe('memberActivity', () => {
  it('pages one projected query per partition on gsi1 and reads the day counter', async () => {
    const { send, queries } = await run()
    expect(send).toHaveBeenCalledTimes(5)
    expect(send.mock.calls.filter(([c]) => c instanceof GetCommand)).toHaveLength(1)
    expect(queries).toEqual([
      {
        TableName: 't',
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :pk',
        ExpressionAttributeValues: { ':pk': 'OWNER#sub1' },
        ProjectionExpression: 'createdAt, deletedAt, safetyDisabled, adminDisabled',
      },
      {
        TableName: 't',
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :pk',
        ExpressionAttributeValues: { ':pk': 'INVITER#sub1' },
        ProjectionExpression: '#st, sentAt, expiresAt',
        ExpressionAttributeNames: { '#st': 'state' },
      },
      expect.objectContaining({
        ExpressionAttributeValues: { ':pk': 'OWNER#sub1' },
        ExclusiveStartKey: { page: 1 },
      }),
      expect.objectContaining({
        ExpressionAttributeValues: { ':pk': 'INVITER#sub1' },
        ExclusiveStartKey: { page: 1 },
      }),
    ])
    for (const input of queries) expect(input).not.toHaveProperty('Select')
  })

  it('counts live, recent and flagged links and invites by state, recency and expiry', async () => {
    const { result } = await run()
    expect(result).toEqual({
      links: 4,
      links7d: 2,
      linksToday: 6,
      flaggedLinks: 2,
      invitesSent: 4,
      invites7d: 2,
      invitesWaiting: 1,
      invitesAccepted: 2,
    })
  })

  it('counts nothing for a member with no links or invites', async () => {
    const send = vi.fn<DocSend>((command: DocCommand) =>
      Promise.resolve(command instanceof GetCommand ? {} : { Items: [] }),
    )
    expect(await memberActivity(deps(send), 'sub1')).toEqual({
      links: 0,
      links7d: 0,
      linksToday: 0,
      flaggedLinks: 0,
      invitesSent: 0,
      invites7d: 0,
      invitesWaiting: 0,
      invitesAccepted: 0,
    })
  })
})

describe('linksToday', () => {
  it('returns 0 when the day item is absent', async () => {
    expect(await linksToday(deps(fakeSend()), 'sub1')).toBe(0)
  })

  it('reads links from the local-date day item', async () => {
    const send = fakeSend({ links: 4 })
    const now = Date.parse('2026-12-03T21:00:00Z')
    expect(await linksToday(deps(send, now, 'Asia/Dubai'), 'sub1')).toBe(4)
    const get = send.mock.calls[0]?.[0] as GetCommand
    expect(get).toBeInstanceOf(GetCommand)
    expect(get.input).toMatchObject({ TableName: 't' })
    expect(get.input.Key?.sk).toBe('DAY#2026-12-04')
    expect(String(get.input.Key?.pk)).toContain('sub1')
  })
})
