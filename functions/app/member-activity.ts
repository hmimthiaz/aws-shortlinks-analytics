import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import {
  INDEX_NAME,
  inviteIndexKey,
  linkIndexKey,
  memberDayKey,
} from '../../src/shared/table-keys.js'
import { DAY_MS } from '../../src/shared/time.js'
import { localDate } from '../stats/day-window.js'
import type { DocSend } from './dynamo.js'

export interface MemberActivity {
  links: number
  links7d: number
  linksToday: number
  flaggedLinks: number
  invitesSent: number
  invites7d: number
  invitesWaiting: number
  invitesAccepted: number
}

export interface ActivityDeps {
  tableName: string
  send: DocSend
  timeZone: string
  now: () => number
}

type Row = Record<string, unknown>

// Reads every item of one gsi1 partition, only the projected attributes.
async function readPartition(
  deps: ActivityDeps,
  pk: string,
  projection: string,
  names?: Record<string, string>,
): Promise<Row[]> {
  const rows: Row[] = []
  let cursor: Record<string, unknown> | undefined
  do {
    const out = await deps.send(
      new QueryCommand({
        TableName: deps.tableName,
        IndexName: INDEX_NAME,
        KeyConditionExpression: 'gsi1pk = :pk',
        ExpressionAttributeValues: { ':pk': pk },
        ProjectionExpression: projection,
        ...(names ? { ExpressionAttributeNames: names } : {}),
        ...(cursor ? { ExclusiveStartKey: cursor } : {}),
      }),
    )
    rows.push(...(out.Items ?? []))
    cursor = out.LastEvaluatedKey
  } while (cursor)
  return rows
}

async function linksTodayAt(deps: ActivityDeps, sub: string, now: number): Promise<number> {
  const out = await deps.send(
    new GetCommand({
      TableName: deps.tableName,
      Key: memberDayKey(sub, localDate(now, deps.timeZone)),
    }),
  )
  const links = out.Item?.links
  return typeof links === 'number' ? links : 0
}

export async function linksToday(deps: ActivityDeps, sub: string): Promise<number> {
  return await linksTodayAt(deps, sub, deps.now())
}

const recent = (value: unknown, since: string): boolean =>
  typeof value === 'string' && value >= since

export async function memberActivity(deps: ActivityDeps, sub: string): Promise<MemberActivity> {
  const now = deps.now()
  const since = new Date(now - 7 * DAY_MS).toISOString()
  const [links, invites, today] = await Promise.all([
    readPartition(
      deps,
      linkIndexKey(sub, '', '').gsi1pk,
      'createdAt, deletedAt, safetyDisabled, adminDisabled',
    ),
    readPartition(deps, inviteIndexKey(sub, '', '').gsi1pk, '#st, sentAt, expiresAt', {
      '#st': 'state',
    }),
    linksTodayAt(deps, sub, now),
  ])
  const live = links.filter((link) => link.deletedAt === undefined)
  return {
    links: live.length,
    links7d: live.filter((link) => recent(link.createdAt, since)).length,
    linksToday: today,
    flaggedLinks: live.filter(
      (link) => link.safetyDisabled !== undefined || link.adminDisabled !== undefined,
    ).length,
    invitesSent: invites.length,
    invites7d: invites.filter((invite) => recent(invite.sentAt, since)).length,
    invitesWaiting: invites.filter(
      (invite) =>
        invite.state === 'open' && typeof invite.expiresAt === 'number' && invite.expiresAt > now,
    ).length,
    invitesAccepted: invites.filter((invite) => invite.state === 'accepted').length,
  }
}
