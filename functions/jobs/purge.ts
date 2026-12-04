import { setTimeout } from 'node:timers/promises'
import {
  AdminDeleteUserCommand,
  UserNotFoundException,
} from '@aws-sdk/client-cognito-identity-provider'
import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import {
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { Limits } from '../../config/schema.js'
import {
  addrKey,
  GRANT_SLOT_PREFIX,
  grantIndexKey,
  grantKey,
  INDEX_NAME,
  linkKey,
  memberKey,
  memberPartition,
  requestKey,
  type ItemKey,
} from '../../src/shared/table-keys.js'
import { searchText } from '../../src/shared/search.js'
import { DAY_MS } from '../../src/shared/time.js'
import type { DocSend } from '../app/dynamo.js'
import { MAX_WRITE_ATTEMPTS } from '../stats/write-totals.js'
import type { CognitoSend, Purger } from './cleanup.js'

const BATCH_SIZE = 25

const TOMBSTONE_REMOVE = [
  'destination',
  'ownerId',
  'ownerDisabled',
  'adminDisabled',
  'safetyDisabled',
  'deletedAt',
  'redirectChain',
  'lastCheckedAt',
  'lastClickedOn',
  'destinationEditedAt',
  'gsi1pk',
  'gsi1sk',
  'clicks',
].join(', ')

export interface PurgeDeps {
  table: string
  statsTable: string
  send: DocSend
  cognitoSend: CognitoSend
  userPoolId: string
  settings: { limits: Pick<Limits, 'deletedLinkRecoveryDays' | 'deletedAccountRecoveryDays'> }
  sleep?: (ms: number) => Promise<void>
}

type StartKey = Record<string, unknown> | undefined
type WriteRequest = NonNullable<BatchWriteCommand['input']['RequestItems']>[string][number]

async function conflicts(run: Promise<unknown>): Promise<boolean> {
  try {
    await run
    return false
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return true
    throw error
  }
}

async function queryAll(
  deps: PurgeDeps,
  input: Omit<QueryCommand['input'], 'ExclusiveStartKey'>,
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = []
  let startKey: StartKey
  do {
    const page = await deps.send(
      new QueryCommand({ ...input, ...(startKey ? { ExclusiveStartKey: startKey } : {}) }),
    )
    items.push(...(page.Items ?? []))
    startKey = page.LastEvaluatedKey
  } while (startKey)
  return items
}

async function deleteBatch(deps: PurgeDeps, tableName: string, keys: ItemKey[]): Promise<void> {
  const sleep = deps.sleep ?? ((ms: number) => setTimeout(ms).then(() => undefined))
  let requests: WriteRequest[] = keys.map((Key) => ({ DeleteRequest: { Key } }))
  for (let attempt = 1; ; attempt++) {
    const out = await deps.send(new BatchWriteCommand({ RequestItems: { [tableName]: requests } }))
    requests = out.UnprocessedItems?.[tableName] ?? []
    if (requests.length === 0) return
    if (attempt >= MAX_WRITE_ATTEMPTS) {
      throw new Error(`Unprocessed deletes remain in ${tableName}`)
    }
    await sleep(100 * 2 ** (attempt - 1))
  }
}

async function deleteKeys(deps: PurgeDeps, tableName: string, keys: ItemKey[]): Promise<void> {
  for (let i = 0; i < keys.length; i += BATCH_SIZE) {
    await deleteBatch(deps, tableName, keys.slice(i, i + BATCH_SIZE))
  }
}

const keyOf = (item: Record<string, unknown>): ItemKey => ({
  pk: String(item.pk),
  sk: String(item.sk),
})

function markPurging(deps: PurgeDeps, code: string, now: number, seenDeletedAt?: string) {
  const base = {
    TableName: deps.table,
    Key: linkKey(code),
    UpdateExpression: 'SET purging = :true',
    ExpressionAttributeNames: { '#s': 'status' },
  }
  if (seenDeletedAt === undefined) {
    return new UpdateCommand({
      ...base,
      ConditionExpression: 'attribute_exists(pk) AND (#s <> :removed OR attribute_exists(purging))',
      ExpressionAttributeValues: { ':true': true, ':removed': 'removed' },
    })
  }
  const cutoff = new Date(now - deps.settings.limits.deletedLinkRecoveryDays * DAY_MS)
  return new UpdateCommand({
    ...base,
    ConditionExpression:
      'attribute_exists(purging) OR (#s <> :removed AND deletedAt = :seen AND deletedAt <= :cutoff)',
    ExpressionAttributeValues: {
      ':true': true,
      ':removed': 'removed',
      ':seen': seenDeletedAt,
      ':cutoff': cutoff.toISOString(),
    },
  })
}

async function purgeLink(
  deps: PurgeDeps,
  code: string,
  now: number,
  seenDeletedAt?: string,
): Promise<void> {
  if (await conflicts(deps.send(markPurging(deps, code, now, seenDeletedAt)))) return
  await deps.send(
    new UpdateCommand({
      TableName: deps.table,
      Key: linkKey(code),
      UpdateExpression: `SET #s = :removed, updatedAt = :nowIso, #search = :search REMOVE ${TOMBSTONE_REMOVE}`,
      ConditionExpression: 'attribute_exists(purging)',
      ExpressionAttributeNames: { '#s': 'status', '#search': 'search' },
      ExpressionAttributeValues: {
        ':removed': 'removed',
        ':nowIso': new Date(now).toISOString(),
        ':search': searchText(code),
      },
    }),
  )
  const stats = await queryAll(deps, {
    TableName: deps.statsTable,
    KeyConditionExpression: 'pk = :pk',
    ProjectionExpression: 'pk, sk',
    ConsistentRead: true,
    ExpressionAttributeValues: { ':pk': linkKey(code).pk },
  })
  await deleteKeys(deps, deps.statsTable, stats.map(keyOf))
  await deps.send(
    new UpdateCommand({
      TableName: deps.table,
      Key: linkKey(code),
      UpdateExpression: 'REMOVE purging',
      ConditionExpression: 'attribute_exists(purging)',
    }),
  )
}

async function deleteUsers(deps: PurgeDeps, usernames: string[]): Promise<void> {
  for (const username of usernames) {
    try {
      await deps.cognitoSend(
        new AdminDeleteUserCommand({ UserPoolId: deps.userPoolId, Username: username }),
      )
    } catch (error) {
      if (!(error instanceof UserNotFoundException)) throw error
    }
  }
}

// Deletes the profile still as purge saw it (addr included) and frees the member's
// address in the same write. True if it changed.
async function deleteProfile(
  deps: PurgeDeps,
  googleSub: string,
  seenDeletedAt: string,
  addr: string,
  now: number,
): Promise<boolean> {
  const profileDelete = {
    TableName: deps.table,
    Key: memberKey(googleSub),
    ConditionExpression: '#s = :deleted AND deletedAt = :seen AND addr = :addr',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: { ':deleted': 'deleted', ':seen': seenDeletedAt, ':addr': addr },
  }
  const item = (
    await deps.send(
      new GetCommand({ TableName: deps.table, Key: addrKey(addr), ConsistentRead: true }),
    )
  ).Item
  // A rejection still running keeps the address until it ends.
  const rejectedUntil = typeof item?.rejectedUntil === 'number' ? item.rejectedUntil : 0
  const ttl = Math.ceil(Math.max(now, rejectedUntil) / 1000)
  try {
    await deps.send(
      new TransactWriteCommand({
        TransactItems: [
          { Delete: profileDelete },
          {
            Update: {
              TableName: deps.table,
              Key: addrKey(addr),
              UpdateExpression: 'SET #ttl = :ttl REMOVE memberSub',
              ConditionExpression: 'memberSub = :sub',
              ExpressionAttributeNames: { '#ttl': 'ttl' },
              ExpressionAttributeValues: { ':sub': googleSub, ':ttl': ttl },
            },
          },
        ],
      }),
    )
    return false
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)) throw error
    const [profile, address] = error.CancellationReasons ?? []
    if (profile?.Code === 'ConditionalCheckFailed') return true
    if (address?.Code !== 'ConditionalCheckFailed') throw error
    return conflicts(deps.send(new DeleteCommand(profileDelete)))
  }
}

async function deletePartition(
  deps: PurgeDeps,
  googleSub: string,
  seenDeletedAt: string,
  addr: string | undefined,
  now: number,
): Promise<void> {
  const items = await queryAll(deps, {
    TableName: deps.table,
    KeyConditionExpression: 'pk = :pk',
    ProjectionExpression: 'pk, sk',
    ExpressionAttributeValues: { ':pk': memberPartition(googleSub) },
  })
  const keys = items.map(keyOf)
  await deleteKeys(
    deps,
    deps.table,
    keys.filter((k) => k.sk !== 'PROFILE'),
  )
  if (keys.some((k) => k.sk === 'PROFILE')) {
    // A profile purge did not read was written since; leave it and the request.
    if (addr === undefined) return
    if (await deleteProfile(deps, googleSub, seenDeletedAt, addr, now)) return
  }
  await deps.send(new DeleteCommand({ TableName: deps.table, Key: requestKey(googleSub) }))
}

async function deleteGrants(deps: PurgeDeps, googleSub: string): Promise<void> {
  const slots = await queryAll(deps, {
    TableName: deps.table,
    KeyConditionExpression: 'pk = :pk AND begins_with(sk, :slot)',
    ExpressionAttributeValues: { ':pk': memberPartition(googleSub), ':slot': GRANT_SLOT_PREFIX },
    ConsistentRead: true,
    ProjectionExpression: 'grantId',
  })
  const indexed = await queryAll(deps, {
    TableName: deps.table,
    IndexName: INDEX_NAME,
    KeyConditionExpression: 'gsi1pk = :pk',
    ExpressionAttributeValues: { ':pk': grantIndexKey(googleSub, '', '').gsi1pk },
    ProjectionExpression: 'pk, sk',
  })
  const keys = new Map<string, ItemKey>()
  for (const slot of slots) {
    const key = grantKey(String(slot.grantId))
    keys.set(key.pk, key)
  }
  for (const item of indexed) keys.set(String(item.pk), keyOf(item))
  await deleteKeys(deps, deps.table, [...keys.values()])
}

async function purgeAccount(
  deps: PurgeDeps,
  googleSub: string,
  usernames: string[],
  now: number,
  seenDeletedAt: string,
): Promise<void> {
  const member = await deps.send(
    new GetCommand({ TableName: deps.table, Key: memberKey(googleSub), ConsistentRead: true }),
  )
  if (member.Item) {
    const due = now - deps.settings.limits.deletedAccountRecoveryDays * DAY_MS
    if (member.Item.status !== 'deleted' || member.Item.deletedAt !== seenDeletedAt) return
    if (Date.parse(seenDeletedAt) > due) return
    const links = await queryAll(deps, {
      TableName: deps.table,
      IndexName: INDEX_NAME,
      KeyConditionExpression: 'gsi1pk = :pk',
      ExpressionAttributeValues: { ':pk': `OWNER#${googleSub}` },
    })
    for (const link of links) await purgeLink(deps, String(link.code), now)
    await deleteUsers(deps, usernames)
  }
  await deleteGrants(deps, googleSub)
  const addr = typeof member.Item?.addr === 'string' ? member.Item.addr : undefined
  await deletePartition(deps, googleSub, seenDeletedAt, addr, now)
}

export function createPurger(deps: PurgeDeps): Purger {
  return {
    link: (code, now, seenDeletedAt) => purgeLink(deps, code, now, seenDeletedAt),
    account: (googleSub, usernames, now, seenDeletedAt) =>
      purgeAccount(deps, googleSub, usernames, now, seenDeletedAt),
  }
}
