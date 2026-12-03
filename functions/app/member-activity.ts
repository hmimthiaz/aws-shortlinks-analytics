import { GetCommand } from '@aws-sdk/lib-dynamodb'
import {
  INDEX_NAME,
  inviteIndexKey,
  linkIndexKey,
  memberDayKey,
} from '../../src/shared/table-keys.js'
import { DAY_MS } from '../../src/shared/time.js'
import { localDate } from '../stats/day-window.js'
import type { DocSend } from './dynamo.js'
import { countQuery, type BaseQuery, type Filter } from './list-query.js'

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

const LIVE: Filter = { expression: 'attribute_not_exists(deletedAt)' }
const FLAGGED: Filter = {
  expression:
    '(attribute_exists(safetyDisabled) OR attribute_exists(adminDisabled)) AND attribute_not_exists(deletedAt)',
}

function indexQuery(tableName: string, pk: string, since?: string): BaseQuery {
  return {
    TableName: tableName,
    IndexName: INDEX_NAME,
    KeyConditionExpression: since ? 'gsi1pk = :pk AND gsi1sk >= :since' : 'gsi1pk = :pk',
    ExpressionAttributeValues: since ? { ':pk': pk, ':since': since } : { ':pk': pk },
  }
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

export async function memberActivity(deps: ActivityDeps, sub: string): Promise<MemberActivity> {
  const { tableName, send } = deps
  const now = deps.now()
  const since = new Date(now - 7 * DAY_MS).toISOString()
  const ownerPk = linkIndexKey(sub, '', '').gsi1pk
  const inviterPk = inviteIndexKey(sub, '', '').gsi1pk
  const [
    links,
    links7d,
    flaggedLinks,
    invitesSent,
    invites7d,
    invitesWaiting,
    invitesAccepted,
    today,
  ] = await Promise.all([
    countQuery(send, indexQuery(tableName, ownerPk), LIVE),
    countQuery(send, indexQuery(tableName, ownerPk, since), LIVE),
    countQuery(send, indexQuery(tableName, ownerPk), FLAGGED),
    countQuery(send, indexQuery(tableName, inviterPk)),
    countQuery(send, indexQuery(tableName, inviterPk, since)),
    countQuery(send, indexQuery(tableName, inviterPk), {
      expression: '#st = :open AND expiresAt > :now',
      names: { '#st': 'state' },
      values: { ':open': 'open', ':now': now },
    }),
    countQuery(send, indexQuery(tableName, inviterPk), {
      expression: '#st = :accepted',
      names: { '#st': 'state' },
      values: { ':accepted': 'accepted' },
    }),
    linksTodayAt(deps, sub, now),
  ])
  return {
    links,
    links7d,
    linksToday: today,
    flaggedLinks,
    invitesSent,
    invites7d,
    invitesWaiting,
    invitesAccepted,
  }
}
