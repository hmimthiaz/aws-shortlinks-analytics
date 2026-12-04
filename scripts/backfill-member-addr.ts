import { pathToFileURL } from 'node:url'
import { DynamoDBClient, TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import {
  DynamoDBDocumentClient,
  GetCommand,
  ScanCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb'
import { loadConfig } from '../config/load.js'
import type { DocSend } from '../functions/app/dynamo.js'
import { memberMark } from '../functions/app/member-store.js'
import { siteNames } from '../lib/naming.js'
import {
  addressDigest,
  createAddressKeyLoader,
  type LoadAddressKey,
} from '../src/shared/address-key.js'
import { addrKey, memberKey } from '../src/shared/table-keys.js'
import { checkAccount } from './aws-account.js'

// Marks the address of every member who joined before invites to members were refused.
// Re-running is safe: a member whose profile and address already agree is left alone.

const USAGE = 'Usage: pnpm run backfill:member-addr [--apply]'

interface BackfillCounts {
  members: number
  done: number
  marked: number
  // Addresses already marked for a different Google account (an address reassigned in Workspace).
  shared: number
  conflicts: number
}

export function parseBackfillArgs(args: string[]): { apply: boolean } {
  if (args.length === 0) return { apply: false }
  if (args.length === 1 && args[0] === '--apply') return { apply: true }
  throw new Error(USAGE)
}

async function readProfiles(send: DocSend, tableName: string) {
  const items: Record<string, unknown>[] = []
  let startKey: Record<string, unknown> | undefined
  do {
    const out = await send(
      new ScanCommand({
        TableName: tableName,
        ConsistentRead: true,
        FilterExpression: 'sk = :profile AND begins_with(pk, :member)',
        ExpressionAttributeValues: { ':profile': 'PROFILE', ':member': 'MEMBER#' },
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
    )
    items.push(...(out.Items ?? []))
    startKey = out.LastEvaluatedKey
  } while (startKey !== undefined)
  return items
}

export async function runBackfill(deps: {
  send: DocSend
  tableName: string
  loadAddressKey: LoadAddressKey
  apply: boolean
  log: (line: string) => void
}): Promise<BackfillCounts> {
  const { send, tableName, apply, log } = deps
  const key = await deps.loadAddressKey()
  const profiles = await readProfiles(send, tableName)
  const counts: BackfillCounts = {
    members: profiles.length,
    done: 0,
    marked: 0,
    shared: 0,
    conflicts: 0,
  }
  for (const profile of profiles) {
    const sub = String(profile.googleSub)
    const digest = addressDigest(key, String(profile.emailNorm))
    const addr = await send(
      new GetCommand({ TableName: tableName, Key: addrKey(digest), ConsistentRead: true }),
    )
    if (profile.addr === digest && addr.Item?.memberSub === sub) {
      counts.done += 1
      continue
    }
    const holder = addr.Item?.memberSub
    if (typeof holder === 'string' && holder !== sub) {
      counts.shared += 1
      continue
    }
    if (!apply) {
      counts.marked += 1
      continue
    }
    try {
      await send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: tableName,
                Key: memberKey(sub),
                UpdateExpression: 'SET addr = :d',
                ConditionExpression:
                  'attribute_exists(pk) AND (attribute_not_exists(addr) OR addr = :d)',
                ExpressionAttributeValues: { ':d': digest },
              },
            },
            memberMark(tableName, digest, sub),
          ],
        }),
      )
      counts.marked += 1
    } catch (error) {
      if (!(error instanceof TransactionCanceledException)) throw error
      counts.conflicts += 1
    }
  }
  if (!apply) log('Dry run: nothing written. Run pnpm run backfill:member-addr --apply to write.')
  log(
    `members ${counts.members}  already marked ${counts.done}  ${apply ? 'marked' : 'to mark'} ${counts.marked}  shared ${counts.shared}  conflicts ${counts.conflicts}`,
  )
  if (counts.shared > 0) {
    log(
      'Shared: the address already belongs to another member (the first account to join with it keeps it); these are left alone and need no rerun.',
    )
  }
  if (counts.conflicts > 0) {
    log('Some members changed while this ran; run pnpm run backfill:member-addr --apply again.')
  }
  return counts
}

async function main(): Promise<void> {
  const config = loadConfig()
  const { apply } = parseBackfillArgs(process.argv.slice(2))
  await checkAccount(config.awsProfile, config.expectedAccountId)
  // Both clients use the checked profile and the configured region.
  const clientConfig = {
    region: config.region,
    ...(config.awsProfile ? { profile: config.awsProfile } : {}),
  }
  const client = DynamoDBDocumentClient.from(new DynamoDBClient(clientConfig))
  const secrets = new SecretsManagerClient(clientConfig)
  const names = siteNames(config.stackSlug)
  const counts = await runBackfill({
    send: async (command) => await client.send(command as ScanCommand),
    tableName: names.table,
    loadAddressKey: createAddressKeyLoader(names.addressKeySecret, (command) =>
      secrets.send(command),
    ),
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
