import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocCommand, DocSend } from '../functions/app/dynamo.js'
import { linksToday, memberActivity } from '../functions/app/member-activity.js'

const NOW = Date.parse('2026-12-03T10:00:00Z')
const SINCE = '2026-11-26T10:00:00.000Z'

type Input = Record<string, unknown> & {
  KeyConditionExpression?: string
  FilterExpression?: string
  ExpressionAttributeNames?: Record<string, string>
  ExpressionAttributeValues?: Record<string, unknown>
}

const counts: Record<string, number> = {
  links: 11,
  links7d: 7,
  flaggedLinks: 2,
  invitesSent: 9,
  invites7d: 4,
  invitesWaiting: 3,
  invitesAccepted: 5,
}

function nameOf(input: Input): string {
  const pk = String(input.ExpressionAttributeValues?.[':pk'])
  const since = input.KeyConditionExpression?.includes(':since') === true
  const filter = input.FilterExpression ?? ''
  if (pk.startsWith('OWNER#')) {
    if (filter.includes('safetyDisabled')) return 'flaggedLinks'
    return since ? 'links7d' : 'links'
  }
  if (filter.includes(':open')) return 'invitesWaiting'
  if (filter.includes(':accepted')) return 'invitesAccepted'
  return since ? 'invites7d' : 'invitesSent'
}

function fakeSend(item?: Record<string, unknown>) {
  return vi.fn<DocSend>((command: DocCommand) => {
    if (command instanceof GetCommand) return Promise.resolve(item ? { Item: item } : {})
    return Promise.resolve({ Count: counts[nameOf(command.input as Input)] })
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
  const byName = Object.fromEntries(queries.map((input) => [nameOf(input), input]))
  return { send, result, queries, byName }
}

describe('memberActivity', () => {
  it('sends seven COUNT queries on gsi1 and one GetItem', async () => {
    const { send, queries } = await run()
    expect(send).toHaveBeenCalledTimes(8)
    expect(queries).toHaveLength(7)
    for (const input of queries) {
      expect(input.Select).toBe('COUNT')
      expect(input.IndexName).toBe('gsi1')
      expect(input.TableName).toBe('t')
    }
    expect(send.mock.calls.filter(([c]) => c instanceof GetCommand)).toHaveLength(1)
  })

  it('counts live links', async () => {
    const { byName } = await run()
    expect(byName.links).toMatchObject({
      KeyConditionExpression: 'gsi1pk = :pk',
      FilterExpression: 'attribute_not_exists(deletedAt)',
      ExpressionAttributeValues: { ':pk': 'OWNER#sub1' },
    })
  })

  it('counts live links of the last seven days', async () => {
    const { byName } = await run()
    expect(byName.links7d).toMatchObject({
      KeyConditionExpression: 'gsi1pk = :pk AND gsi1sk >= :since',
      FilterExpression: 'attribute_not_exists(deletedAt)',
      ExpressionAttributeValues: { ':pk': 'OWNER#sub1', ':since': SINCE },
    })
  })

  it('counts flagged live links', async () => {
    const { byName } = await run()
    expect(byName.flaggedLinks).toMatchObject({
      KeyConditionExpression: 'gsi1pk = :pk',
      FilterExpression:
        '(attribute_exists(safetyDisabled) OR attribute_exists(adminDisabled)) AND attribute_not_exists(deletedAt)',
      ExpressionAttributeValues: { ':pk': 'OWNER#sub1' },
    })
  })

  it('counts invites sent', async () => {
    const { byName } = await run()
    expect(byName.invitesSent).toEqual(
      expect.objectContaining({
        KeyConditionExpression: 'gsi1pk = :pk',
        ExpressionAttributeValues: { ':pk': 'INVITER#sub1' },
      }),
    )
    expect(byName.invitesSent?.FilterExpression).toBeUndefined()
  })

  it('counts invites of the last seven days', async () => {
    const { byName } = await run()
    expect(byName.invites7d).toMatchObject({
      KeyConditionExpression: 'gsi1pk = :pk AND gsi1sk >= :since',
      ExpressionAttributeValues: { ':pk': 'INVITER#sub1', ':since': SINCE },
    })
    expect(byName.invites7d?.FilterExpression).toBeUndefined()
  })

  it('counts open unexpired invites against now in epoch ms', async () => {
    const { byName } = await run()
    expect(byName.invitesWaiting).toMatchObject({
      KeyConditionExpression: 'gsi1pk = :pk',
      FilterExpression: '#st = :open AND expiresAt > :now',
      ExpressionAttributeNames: { '#st': 'state' },
      ExpressionAttributeValues: { ':pk': 'INVITER#sub1', ':open': 'open', ':now': NOW },
    })
  })

  it('counts accepted invites', async () => {
    const { byName } = await run()
    expect(byName.invitesAccepted).toMatchObject({
      KeyConditionExpression: 'gsi1pk = :pk',
      FilterExpression: '#st = :accepted',
      ExpressionAttributeNames: { '#st': 'state' },
      ExpressionAttributeValues: { ':pk': 'INVITER#sub1', ':accepted': 'accepted' },
    })
  })

  it('maps each count to its field', async () => {
    const { result } = await run()
    expect(result).toEqual({ ...counts, linksToday: 6 })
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
