import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import { GetCommand, ScanCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import {
  cachedMatcher,
  entryMatches,
  type BlocklistEntry,
  type BlocklistStore,
} from '../../src/check/blocklist.js'
import { safetyHold } from '../../src/check/check-link.js'
import { linkUrlKeys, type UrlKey } from '../../src/check/url-key.js'
import { linkKey } from '../../src/shared/link-item.js'
import { deriveStatus } from '../../src/shared/link-state.js'
import { blocklistEntryKey } from '../../src/shared/table-keys.js'
import type { DocSend } from '../app/dynamo.js'

export interface JobDeps {
  tableName: string
  send: DocSend
  blocklist: BlocklistStore
  domain: string
  limits: { blocklistCacheSeconds: number; maxRedirectHops: number }
  now: () => number
  sleep: (ms: number) => Promise<void>
}

type Item = Record<string, unknown>
type StartKey = Record<string, unknown> | undefined

const OTHER_FLAGS = ['ownerDisabled', 'adminDisabled', 'deletedAt', 'purging'] as const

interface ScanFilter {
  FilterExpression: string
  ExpressionAttributeNames: Record<string, string>
  ExpressionAttributeValues: Record<string, string>
}

const LIVE_LINKS: ScanFilter = {
  FilterExpression: 'sk = :link AND #s <> :removed',
  ExpressionAttributeNames: { '#s': 'status' },
  ExpressionAttributeValues: { ':link': 'LINK', ':removed': 'removed' },
}

function heldLinks(entryId: string): ScanFilter {
  return {
    FilterExpression:
      'sk = :link AND safetyDisabled.#src = :blocklist AND safetyDisabled.entryId = :entryId',
    ExpressionAttributeNames: { '#src': 'source' },
    ExpressionAttributeValues: { ':link': 'LINK', ':blocklist': 'blocklist', ':entryId': entryId },
  }
}

function encodeCursor(key: StartKey): string | undefined {
  return key ? Buffer.from(JSON.stringify(key)).toString('base64url') : undefined
}

function decodeCursor(cursor: string | undefined): StartKey {
  return cursor
    ? (JSON.parse(Buffer.from(cursor, 'base64url').toString()) as Record<string, unknown>)
    : undefined
}

function linkKeys(item: Item): UrlKey[] {
  const chain = Array.isArray(item.redirectChain) ? (item.redirectChain as string[]) : []
  return linkUrlKeys(typeof item.destination === 'string' ? item.destination : undefined, chain)
}

async function scanPage(
  deps: JobDeps,
  filter: ScanFilter,
  startKey: StartKey,
): Promise<{ items: Item[]; next: StartKey }> {
  const out = await deps.send(
    new ScanCommand({
      TableName: deps.tableName,
      ...filter,
      ...(startKey ? { ExclusiveStartKey: startKey } : {}),
    }),
  )
  return { items: out.Items ?? [], next: out.LastEvaluatedKey }
}

async function conflicts(run: Promise<unknown>): Promise<boolean> {
  try {
    await run
    return false
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return true
    throw error
  }
}

function blocklistHold(deps: JobDeps, entryId: string, now: string) {
  return safetyHold(
    { ok: false, reason: 'blocklist', entryId },
    now,
    deps.domain,
    deps.limits.maxRedirectHops,
  )
}

function iso(deps: JobDeps): string {
  return new Date(deps.now()).toISOString()
}

function sweepTarget(entry: BlocklistEntry, item: Item): boolean {
  return item.safetyDisabled === undefined && entryMatches(entry, linkKeys(item))
}

type DisableOutcome = 'disabled' | 'skipped' | 'inactive'

// Holds the link only while it still points where the scan saw it and the entry is still active.
async function disableLink(deps: JobDeps, item: Item, entryId: string): Promise<DisableOutcome> {
  const now = iso(deps)
  const chain = item.redirectChain
  try {
    await deps.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: deps.tableName,
              Key: linkKey(String(item.code)),
              UpdateExpression: 'SET safetyDisabled = :hold, #s = :disabled, updatedAt = :now',
              ConditionExpression:
                'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(safetyDisabled)' +
                ' AND destination = :seen AND ' +
                (chain === undefined
                  ? 'attribute_not_exists(redirectChain)'
                  : 'redirectChain = :chain'),
              ExpressionAttributeNames: { '#s': 'status' },
              ExpressionAttributeValues: {
                ':hold': blocklistHold(deps, entryId, now),
                ':disabled': 'disabled',
                ':removed': 'removed',
                ':now': now,
                ':seen': item.destination,
                ...(chain === undefined ? {} : { ':chain': chain }),
              },
            },
          },
          {
            ConditionCheck: {
              TableName: deps.tableName,
              Key: blocklistEntryKey(entryId),
              ConditionExpression: '#state = :active',
              ExpressionAttributeNames: { '#state': 'state' },
              ExpressionAttributeValues: { ':active': 'active' },
            },
          },
        ],
      }),
    )
    return 'disabled'
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)) throw error
    const codes = (error.CancellationReasons ?? []).map((reason) => reason.Code)
    if (codes[1] === 'ConditionalCheckFailed') return 'inactive'
    if (codes[0] === 'ConditionalCheckFailed' || codes.includes('TransactionConflict')) {
      return 'skipped'
    }
    throw error
  }
}

export async function previewEntry(
  deps: JobDeps,
  entryId: string,
): Promise<{ count: number } | undefined> {
  const entry = await deps.blocklist.get(entryId)
  if (!entry) return undefined
  let count = 0
  let startKey: StartKey
  do {
    const page = await scanPage(deps, LIVE_LINKS, startKey)
    count += page.items.filter((item) => sweepTarget(entry, item)).length
    startKey = page.next
  } while (startKey)
  await deps.blocklist.setPreviewCount(entryId, count)
  return { count }
}

export async function sweepEntry(
  deps: JobDeps,
  entryId: string,
): Promise<{ disabled: number } | undefined> {
  const entry = await deps.blocklist.get(entryId)
  if (!entry || entry.state !== 'active' || entry.sweptAt) return undefined
  let disabled = entry.disabledCount ?? 0

  const runPass = async (start: StartKey): Promise<boolean> => {
    let startKey = start
    do {
      const page = await scanPage(deps, LIVE_LINKS, startKey)
      for (const item of page.items) {
        if (!sweepTarget(entry, item)) continue
        const outcome = await disableLink(deps, item, entryId)
        if (outcome === 'inactive') return false
        if (outcome === 'disabled') disabled += 1
      }
      startKey = page.next
      const cursor = encodeCursor(startKey)
      const saved = await deps.blocklist.saveSweep(
        entryId,
        cursor ? { cursor, disabledCount: disabled } : { disabledCount: disabled },
      )
      if (!saved) return false
    } while (startKey)
    return true
  }

  if (!(await runPass(decodeCursor(entry.sweepCursor)))) return { disabled }
  await deps.sleep(deps.limits.blocklistCacheSeconds * 1000)
  if (!(await runPass(undefined))) return { disabled }
  await deps.blocklist.finishSweep(entryId, iso(deps), disabled)
  return { disabled }
}

function clearCommand(deps: JobDeps, item: Item, entryId: string): UpdateCommand {
  const guards = OTHER_FLAGS.map((flag) =>
    item[flag] !== undefined
      ? ` AND attribute_exists(${flag})`
      : ` AND attribute_not_exists(${flag})`,
  )
  const status = deriveStatus({
    ...(item.ownerDisabled !== undefined ? { ownerDisabled: true as const } : {}),
    ...(item.adminDisabled !== undefined ? { adminDisabled: true as const } : {}),
    ...(item.deletedAt !== undefined ? { deletedAt: item.deletedAt as string } : {}),
    ...(item.purging !== undefined ? { purging: true as const } : {}),
  })
  return new UpdateCommand({
    TableName: deps.tableName,
    Key: linkKey(String(item.code)),
    UpdateExpression: 'SET #s = :status, updatedAt = :now REMOVE safetyDisabled',
    ConditionExpression: '#s <> :removed AND safetyDisabled.entryId = :entryId' + guards.join(''),
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: {
      ':status': status,
      ':now': iso(deps),
      ':removed': 'removed',
      ':entryId': entryId,
    },
  })
}

async function clearHold(deps: JobDeps, item: Item, entryId: string): Promise<boolean> {
  const code = String(item.code)
  if (!(await conflicts(deps.send(clearCommand(deps, item, entryId))))) return true
  const out = await deps.send(
    new GetCommand({ TableName: deps.tableName, Key: linkKey(code), ConsistentRead: true }),
  )
  if (out.Item && !(await conflicts(deps.send(clearCommand(deps, out.Item, entryId))))) {
    return true
  }
  console.warn('Re-enable skipped', { code })
  return false
}

async function moveHold(
  deps: JobDeps,
  item: Item,
  entryId: string,
  toEntryId: string,
): Promise<boolean> {
  const now = iso(deps)
  const failed = await conflicts(
    deps.send(
      new UpdateCommand({
        TableName: deps.tableName,
        Key: linkKey(String(item.code)),
        UpdateExpression: 'SET safetyDisabled = :hold, updatedAt = :now',
        ConditionExpression: '#s <> :removed AND safetyDisabled.entryId = :entryId',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: {
          ':hold': blocklistHold(deps, toEntryId, now),
          ':now': now,
          ':removed': 'removed',
          ':entryId': entryId,
        },
      }),
    ),
  )
  return !failed
}

export async function reenableEntry(
  deps: JobDeps,
  entryId: string,
): Promise<{ reenabled: number; moved: number }> {
  let reenabled = 0
  let moved = 0
  let startKey: StartKey
  do {
    const page = await scanPage(deps, heldLinks(entryId), startKey)
    for (const item of page.items) {
      const matcher = cachedMatcher(() => deps.blocklist.list(), 0, deps.now)
      const hit = await matcher.match(linkKeys(item))
      if (hit) {
        if (await moveHold(deps, item, entryId, hit.entryId)) moved += 1
      } else if (await clearHold(deps, item, entryId)) {
        reenabled += 1
      }
    }
    startKey = page.next
  } while (startKey)
  return { reenabled, moved }
}
