import { pathToFileURL } from 'node:url'
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { loadConfig } from '../config/load.js'
import { siteNames } from '../lib/naming.js'
import { checkAccount } from './aws-account.js'
import { planMigration } from './migrate/plan.js'

export type MigrateCommand = ScanCommand | QueryCommand | PutCommand | UpdateCommand | DeleteCommand

export interface MigrateOutput {
  Items?: Record<string, unknown>[]
  LastEvaluatedKey?: Record<string, unknown>
}

export type MigrateSend = (command: MigrateCommand) => Promise<MigrateOutput>

export interface MigrateCounts {
  links: number
  updates: number
  member: 'create' | 'exists'
  tombstones: number
  statsRows: number
  applied: number
  conflicts: number
  statsDeleted: number
}

const USAGE = 'Usage: pnpm run migrate:phase6 [--apply]'

export function parseMigrateArgs(args: string[]): { apply: boolean } {
  if (args.length === 0) return { apply: false }
  if (args.length === 1 && args[0] === '--apply') return { apply: true }
  throw new Error(USAGE)
}

async function readAll(
  send: MigrateSend,
  page: (startKey: Record<string, unknown> | undefined) => MigrateCommand,
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = []
  let startKey: Record<string, unknown> | undefined
  do {
    const output = await send(page(startKey))
    items.push(...(output.Items ?? []))
    startKey = output.LastEvaluatedKey
  } while (startKey !== undefined)
  return items
}

async function conditional(send: MigrateSend, command: MigrateCommand): Promise<boolean> {
  try {
    await send(command)
    return true
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false
    throw error
  }
}

export async function runMigration(deps: {
  send: MigrateSend
  dataTable: string
  statsTable: string
  adminGoogleSub: string
  adminEmail: string
  apply: boolean
  now: string
  log: (line: string) => void
}): Promise<MigrateCounts> {
  const { send, dataTable, statsTable, apply, log } = deps
  const items = await readAll(
    send,
    (startKey) =>
      new ScanCommand({
        TableName: dataTable,
        ConsistentRead: true,
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
  )
  const plan = planMigration(dataTable, {
    items,
    adminGoogleSub: deps.adminGoogleSub,
    adminEmail: deps.adminEmail,
    now: deps.now,
  })

  const statsKeys: { pk: unknown; sk: unknown }[] = []
  for (const code of plan.tombstoneCodes) {
    const rows = await readAll(
      send,
      (startKey) =>
        new QueryCommand({
          TableName: statsTable,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': `LINK#${code}` },
          ProjectionExpression: 'pk, sk',
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
    )
    for (const row of rows) statsKeys.push({ pk: row.pk, sk: row.sk })
  }

  const counts: MigrateCounts = {
    links: plan.links,
    updates: plan.updates.length,
    member: plan.member ? 'create' : 'exists',
    tombstones: plan.tombstoneCodes.length,
    statsRows: statsKeys.length,
    applied: 0,
    conflicts: 0,
    statsDeleted: 0,
  }

  if (!apply) log('Dry run: nothing written. Run pnpm run migrate:phase6 --apply to write.')
  log(
    `links ${counts.links}  updates ${counts.updates}  member ${counts.member}  tombstones ${counts.tombstones}  stats rows ${counts.statsRows}`,
  )
  if (!apply) return counts

  let memberCreated = false
  if (plan.member) {
    memberCreated = await conditional(send, new PutCommand(plan.member))
    if (!memberCreated) counts.conflicts += 1
  }
  for (const update of plan.updates) {
    if (await conditional(send, new UpdateCommand(update))) counts.applied += 1
    else counts.conflicts += 1
  }
  for (const key of statsKeys) {
    await send(new DeleteCommand({ TableName: statsTable, Key: key }))
    counts.statsDeleted += 1
  }

  log(
    `applied ${counts.applied}  conflicts ${counts.conflicts}  member ${memberCreated ? 'created' : 'exists'}  stats rows deleted ${counts.statsDeleted}`,
  )
  if (counts.conflicts > 0) {
    log('Some items changed while migrating; run pnpm run migrate:phase6 again.')
  }
  return counts
}

async function main(): Promise<void> {
  const config = loadConfig()
  const { apply } = parseMigrateArgs(process.argv.slice(2))
  await checkAccount(config.awsProfile, config.expectedAccountId)
  const client = DynamoDBDocumentClient.from(
    new DynamoDBClient({
      region: config.region,
      ...(config.awsProfile ? { profile: config.awsProfile } : {}),
    }),
  )
  const names = siteNames(config.stackSlug)
  const counts = await runMigration({
    send: async (command) => await client.send(command as ScanCommand),
    dataTable: names.table,
    statsTable: names.statsTable,
    adminGoogleSub: config.adminGoogleSub,
    adminEmail: config.adminEmail,
    apply,
    now: new Date().toISOString(),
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
