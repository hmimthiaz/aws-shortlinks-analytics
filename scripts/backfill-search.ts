import { pathToFileURL } from 'node:url'
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { loadConfig } from '../config/load.js'
import type { DocSend } from '../functions/app/dynamo.js'
import { inviteSearchFields, type InviteItem } from '../functions/app/invite-store.js'
import { linkIndexFields } from '../functions/app/link-store.js'
import {
  blockIndexFields,
  memberSearchFields,
  type MemberItem,
} from '../functions/app/member-store.js'
import { requestSearchFields, type RequestItem } from '../functions/app/request-store.js'
import { siteNames } from '../lib/naming.js'
import { checkAccount } from './aws-account.js'

// Gives existing items the search text, index keys and lifetime clicks the writers now keep.
// Re-running is safe: an item whose stored values already match is left alone, and a link's
// clicks are set only when it has none, so a re-run never changes an existing click count.

const USAGE = 'Usage: pnpm run backfill:search [--apply]'

type Item = Record<string, unknown>
type Kind = 'links' | 'members' | 'requests' | 'blocks' | 'invites'

interface BackfillCounts {
  links: number
  members: number
  requests: number
  blocks: number
  invites: number
  done: number
  updated: number
  conflicts: number
}

interface Deps {
  send: DocSend
  tableName: string
  statsTableName: string
  apply: boolean
  log: (line: string) => void
}

// What an item should hold: attributes to set, attributes that must be absent, and the
// source fields whose scanned values the write is conditioned on.
interface Target {
  expected: Record<string, string>
  absent: string[]
  sources: string[]
}

type Outcome = 'done' | 'updated' | 'conflict'

export function parseBackfillArgs(args: string[]): { apply: boolean } {
  if (args.length === 0) return { apply: false }
  if (args.length === 1 && args[0] === '--apply') return { apply: true }
  throw new Error(USAGE)
}

function kindOf(item: Item): Kind | undefined {
  const pk = String(item.pk)
  if (item.sk === 'LINK' && pk.startsWith('LINK#')) return 'links'
  if (item.sk === 'PROFILE' && pk.startsWith('MEMBER#')) return 'members'
  if (item.sk === 'REQUEST') return 'requests'
  if (item.sk === 'BLOCK') return 'blocks'
  if (item.sk === 'INVITE') return 'invites'
  return undefined
}

async function scanAll(send: DocSend, tableName: string): Promise<Item[]> {
  const items: Item[] = []
  let startKey: Item | undefined
  do {
    const out = await send(
      new ScanCommand({
        TableName: tableName,
        ConsistentRead: true,
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
    )
    items.push(...(out.Items ?? []))
    startKey = out.LastEvaluatedKey
  } while (startKey !== undefined)
  return items
}

async function sumDayTotals(send: DocSend, statsTableName: string, pk: string): Promise<number> {
  let sum = 0
  let startKey: Item | undefined
  do {
    const out = await send(
      new QueryCommand({
        TableName: statsTableName,
        ConsistentRead: true,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :day)',
        ExpressionAttributeValues: { ':pk': pk, ':day': 'DAY#' },
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
    )
    for (const day of out.Items ?? []) {
      if (typeof day.clicks === 'number') sum += day.clicks
    }
    startKey = out.LastEvaluatedKey
  } while (startKey !== undefined)
  return sum
}

// search is a DynamoDB reserved word, so it always goes through a name placeholder.
function attrName(attr: string, names: Record<string, string>): string {
  if (attr !== 'search') return attr
  names['#search'] = 'search'
  return '#search'
}

function matches(item: Item, target: Target): boolean {
  return (
    Object.entries(target.expected).every(([attr, value]) => item[attr] === value) &&
    target.absent.every((attr) => item[attr] === undefined)
  )
}

async function update(
  deps: Deps,
  input: ConstructorParameters<typeof UpdateCommand>[0],
): Promise<Outcome> {
  try {
    await deps.send(new UpdateCommand(input))
    return 'updated'
  } catch (error) {
    if (!(error instanceof ConditionalCheckFailedException)) throw error
    return 'conflict'
  }
}

async function settle(deps: Deps, item: Item, target: Target): Promise<Outcome> {
  if (matches(item, target)) return 'done'
  if (!deps.apply) return 'updated'
  const names: Record<string, string> = {}
  const values: Record<string, unknown> = {}
  const sets = Object.entries(target.expected).map(([attr, value]) => {
    values[`:${attr}`] = value
    return `${attrName(attr, names)} = :${attr}`
  })
  const removes = target.absent
    .filter((attr) => item[attr] !== undefined)
    .map((attr) => attrName(attr, names))
  const conditions = ['attribute_exists(pk)']
  for (const source of target.sources) {
    names[`#${source}`] = source
    if (item[source] === undefined) {
      conditions.push(`attribute_not_exists(#${source})`)
    } else {
      values[`:${source}`] = item[source]
      conditions.push(`#${source} = :${source}`)
    }
  }
  const expression = [
    sets.length > 0 ? `SET ${sets.join(', ')}` : '',
    removes.length > 0 ? `REMOVE ${removes.join(', ')}` : '',
  ]
  return await update(deps, {
    TableName: deps.tableName,
    Key: { pk: item.pk, sk: item.sk },
    UpdateExpression: expression.filter(Boolean).join(' '),
    ConditionExpression: conditions.join(' AND '),
    ExpressionAttributeNames: names,
    ...(Object.keys(values).length > 0 ? { ExpressionAttributeValues: values } : {}),
  })
}

function memberTarget(item: Item): Target {
  const fields = memberSearchFields(item as unknown as MemberItem)
  return {
    expected: fields,
    absent: fields.nameSearch === undefined ? ['nameSearch'] : [],
    sources: ['email', 'googleSub', 'name'],
  }
}

function requestTarget(item: Item): Target {
  const fields = requestSearchFields(item as unknown as RequestItem)
  return {
    expected: fields,
    absent: fields.nameSearch === undefined ? ['nameSearch'] : [],
    sources: ['email', 'googleSub', 'reason', 'name'],
  }
}

function blockTarget(item: Item): Target {
  const kind = String(item.pk).startsWith('BLOCK#SUB#') ? 'sub' : 'email'
  const block = {
    kind,
    googleSub: item.googleSub as string | undefined,
    emailNorm: item.emailNorm as string | undefined,
    reason: item.reason as string | undefined,
    createdAt: String(item.createdAt),
  } as const
  return {
    expected: blockIndexFields(block),
    absent: [],
    sources: ['emailNorm', 'googleSub', 'reason', 'createdAt'],
  }
}

function inviteTarget(item: Item): Target {
  const invite = item as Pick<InviteItem, 'sentTo' | 'email'>
  const sources = ['sentTo', 'email']
  // An accepted, cancelled or expired invite keeps no address, so it keeps no search text.
  if (invite.sentTo === undefined && invite.email === undefined) {
    return { expected: {}, absent: ['search'], sources }
  }
  return { expected: inviteSearchFields(invite), absent: [], sources }
}

async function settleRemovedLink(deps: Deps, link: Item, code: string): Promise<Outcome> {
  const expected = linkIndexFields(code, undefined, String(link.createdAt))
  if (matches(link, { expected, absent: ['clicks'], sources: [] })) return 'done'
  if (!deps.apply) return 'updated'
  return await update(deps, {
    TableName: deps.tableName,
    Key: { pk: link.pk, sk: link.sk },
    UpdateExpression: 'SET #search = :search, gsi2pk = :gsi2pk, gsi2sk = :gsi2sk REMOVE clicks',
    ConditionExpression: '#s = :removed',
    ExpressionAttributeNames: { '#search': 'search', '#s': 'status' },
    ExpressionAttributeValues: {
      ':search': expected.search,
      ':gsi2pk': expected.gsi2pk,
      ':gsi2sk': expected.gsi2sk,
      ':removed': 'removed',
    },
  })
}

async function settleLink(deps: Deps, scanned: Item): Promise<Outcome> {
  const key = { pk: scanned.pk, sk: scanned.sk }
  const read = await deps.send(
    new GetCommand({ TableName: deps.tableName, Key: key, ConsistentRead: true }),
  )
  const link = read.Item
  if (link === undefined) return 'done'
  const code = String(link.pk).slice('LINK#'.length)
  if (link.status === 'removed') return await settleRemovedLink(deps, link, code)
  // A link that already has clicks keeps them; only a link without clicks gets its day totals.
  const hasClicks = link.clicks !== undefined
  const destination = link.destination as string | undefined
  const expected = linkIndexFields(code, destination, String(link.createdAt))
  if (matches(link, { expected, absent: [], sources: [] }) && hasClicks) return 'done'
  if (!deps.apply) return 'updated'
  const values: Record<string, unknown> = {
    ':search': expected.search,
    ':gsi2pk': expected.gsi2pk,
    ':gsi2sk': expected.gsi2sk,
  }
  const conditions = ['attribute_exists(pk)']
  if (destination === undefined) {
    conditions.push('attribute_not_exists(destination)')
  } else {
    values[':d'] = destination
    conditions.push('destination = :d')
  }
  let setClicks = ''
  if (!hasClicks) {
    // A click recorded after this read creates clicks first, so the condition fails and a re-run
    // finds the link done.
    values[':sum'] = await sumDayTotals(deps.send, deps.statsTableName, String(link.pk))
    conditions.push('attribute_not_exists(clicks)')
    setClicks = ', clicks = :sum'
  }
  return await update(deps, {
    TableName: deps.tableName,
    Key: key,
    UpdateExpression: `SET #search = :search, gsi2pk = :gsi2pk, gsi2sk = :gsi2sk${setClicks}`,
    ConditionExpression: conditions.join(' AND '),
    ExpressionAttributeNames: { '#search': 'search' },
    ExpressionAttributeValues: values,
  })
}

async function settleItem(deps: Deps, kind: Kind, item: Item): Promise<Outcome> {
  switch (kind) {
    case 'links':
      return await settleLink(deps, item)
    case 'members':
      return await settle(deps, item, memberTarget(item))
    case 'requests':
      return await settle(deps, item, requestTarget(item))
    case 'blocks':
      return await settle(deps, item, blockTarget(item))
    case 'invites':
      return await settle(deps, item, inviteTarget(item))
  }
}

export async function runBackfill(deps: Deps): Promise<BackfillCounts> {
  const { apply, log } = deps
  if (!apply) log('Dry run: nothing written. Run pnpm run backfill:search --apply to write.')
  const counts: BackfillCounts = {
    links: 0,
    members: 0,
    requests: 0,
    blocks: 0,
    invites: 0,
    done: 0,
    updated: 0,
    conflicts: 0,
  }
  for (const item of await scanAll(deps.send, deps.tableName)) {
    const kind = kindOf(item)
    if (kind === undefined) continue
    counts[kind] += 1
    const outcome = await settleItem(deps, kind, item)
    if (outcome === 'done') counts.done += 1
    else if (outcome === 'updated') counts.updated += 1
    else counts.conflicts += 1
  }
  log(
    `links ${counts.links}  members ${counts.members}  requests ${counts.requests}  blocks ${counts.blocks}  invites ${counts.invites}  already done ${counts.done}  ${apply ? 'updated' : 'to update'} ${counts.updated}  conflicts ${counts.conflicts}`,
  )
  if (counts.conflicts > 0) {
    log('Some items changed while this ran; run pnpm run backfill:search --apply again.')
  }
  return counts
}

async function main(): Promise<void> {
  const config = loadConfig()
  const { apply } = parseBackfillArgs(process.argv.slice(2))
  await checkAccount(config.awsProfile, config.expectedAccountId)
  // The client uses the checked profile and the configured region.
  const client = DynamoDBDocumentClient.from(
    new DynamoDBClient({
      region: config.region,
      ...(config.awsProfile ? { profile: config.awsProfile } : {}),
    }),
  )
  const names = siteNames(config.stackSlug)
  const counts = await runBackfill({
    send: async (command) => await client.send(command as ScanCommand),
    tableName: names.table,
    statsTableName: names.statsTable,
    apply,
    log: (line) => console.log(line),
  })
  if (counts.conflicts > 0) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
