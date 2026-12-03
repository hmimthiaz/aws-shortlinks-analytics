import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { nanoid } from 'nanoid'
import type { EntryKind, EntryType } from './blocklist-entry.js'
import { matchesAddress, matchesDomain, type UrlKey } from './url-key.js'
import type { DocSend } from '../../functions/app/dynamo.js'
import { BLOCKLIST_PK, blocklistEntryKey } from '../shared/table-keys.js'

export interface BlocklistEntry {
  entryId: string
  kind: EntryKind
  value: string
  type: EntryType
  reason: string
  addedBy: string
  createdAt: string
  state: 'preview' | 'active' | 'removed'
  confirmedAt?: string
  removedAt?: string
  previewCount?: number
  privateSuffix?: true
  sweepCursor?: string
  sweptAt?: string
  disabledCount?: number
}

export interface DraftInput {
  kind: EntryKind
  value: string
  type: EntryType
  reason: string
  addedBy: string
  privateSuffix: boolean
  now: string
}

export interface BlocklistStore {
  list(): Promise<BlocklistEntry[]>
  get(entryId: string): Promise<BlocklistEntry | undefined>
  draft(input: DraftInput): Promise<BlocklistEntry>
  activate(entryId: string, now: string): Promise<'ok' | 'not_found' | 'not_preview'>
  remove(entryId: string, now: string): Promise<boolean>
  setPreviewCount(entryId: string, count: number): Promise<void>
  saveSweep(entryId: string, progress: { cursor?: string; disabledCount: number }): Promise<boolean>
  finishSweep(entryId: string, at: string, disabledCount: number): Promise<void>
}

function toEntry(item: Record<string, unknown>): BlocklistEntry {
  const entry = { ...item }
  delete entry.pk
  delete entry.sk
  return entry as unknown as BlocklistEntry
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

export function dynamoBlocklistStore(
  tableName: string,
  send: DocSend,
  newId: () => string = () => nanoid(12),
): BlocklistStore {
  const get = async (entryId: string): Promise<BlocklistEntry | undefined> => {
    const out = await send(
      new GetCommand({
        TableName: tableName,
        Key: blocklistEntryKey(entryId),
        ConsistentRead: true,
      }),
    )
    return out.Item ? toEntry(out.Item) : undefined
  }

  return {
    async list() {
      const entries: BlocklistEntry[] = []
      let startKey: Record<string, unknown> | undefined
      do {
        const out = await send(
          new QueryCommand({
            TableName: tableName,
            KeyConditionExpression: 'pk = :pk',
            ExpressionAttributeValues: { ':pk': BLOCKLIST_PK },
            ...(startKey ? { ExclusiveStartKey: startKey } : {}),
          }),
        )
        entries.push(...(out.Items ?? []).map(toEntry))
        startKey = out.LastEvaluatedKey
      } while (startKey)
      return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    },

    get,

    async draft(input) {
      const entryId = newId()
      const entry: BlocklistEntry = {
        entryId,
        kind: input.kind,
        value: input.value,
        type: input.type,
        reason: input.reason,
        addedBy: input.addedBy,
        createdAt: input.now,
        state: 'preview',
        ...(input.privateSuffix ? { privateSuffix: true as const } : {}),
      }
      await send(
        new PutCommand({
          TableName: tableName,
          Item: { ...blocklistEntryKey(entryId), ...entry },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      )
      return entry
    },

    async activate(entryId, now) {
      const failed = await conflicts(
        send(
          new UpdateCommand({
            TableName: tableName,
            Key: blocklistEntryKey(entryId),
            UpdateExpression: 'SET #state = :active, confirmedAt = :now',
            ConditionExpression: 'attribute_exists(pk) AND #state = :preview',
            ExpressionAttributeNames: { '#state': 'state' },
            ExpressionAttributeValues: { ':active': 'active', ':preview': 'preview', ':now': now },
          }),
        ),
      )
      if (!failed) return 'ok'
      const current = await get(entryId)
      return !current || current.state === 'removed' ? 'not_found' : 'not_preview'
    },

    async remove(entryId, now) {
      const failed = await conflicts(
        send(
          new UpdateCommand({
            TableName: tableName,
            Key: blocklistEntryKey(entryId),
            UpdateExpression: 'SET #state = :removed, removedAt = :now',
            ConditionExpression: 'attribute_exists(pk) AND #state <> :removed',
            ExpressionAttributeNames: { '#state': 'state' },
            ExpressionAttributeValues: { ':removed': 'removed', ':now': now },
          }),
        ),
      )
      return !failed
    },

    async setPreviewCount(entryId, count) {
      await conflicts(
        send(
          new UpdateCommand({
            TableName: tableName,
            Key: blocklistEntryKey(entryId),
            UpdateExpression: 'SET previewCount = :n',
            ConditionExpression: 'attribute_exists(pk)',
            ExpressionAttributeValues: { ':n': count },
          }),
        ),
      )
    },

    async saveSweep(entryId, progress) {
      const { cursor, disabledCount } = progress
      const failed = await conflicts(
        send(
          new UpdateCommand({
            TableName: tableName,
            Key: blocklistEntryKey(entryId),
            UpdateExpression: cursor
              ? 'SET sweepCursor = :cursor, disabledCount = :n'
              : 'SET disabledCount = :n REMOVE sweepCursor',
            ConditionExpression: 'attribute_exists(pk) AND #state = :active',
            ExpressionAttributeNames: { '#state': 'state' },
            ExpressionAttributeValues: cursor
              ? { ':active': 'active', ':cursor': cursor, ':n': disabledCount }
              : { ':active': 'active', ':n': disabledCount },
          }),
        ),
      )
      return !failed
    },

    async finishSweep(entryId, at, disabledCount) {
      await conflicts(
        send(
          new UpdateCommand({
            TableName: tableName,
            Key: blocklistEntryKey(entryId),
            UpdateExpression: 'SET sweptAt = :at, disabledCount = :n REMOVE sweepCursor',
            ConditionExpression: 'attribute_exists(pk)',
            ExpressionAttributeValues: { ':at': at, ':n': disabledCount },
          }),
        ),
      )
    },
  }
}

export function entryMatches(
  entry: Pick<BlocklistEntry, 'kind' | 'value'>,
  keys: UrlKey[],
): boolean {
  const matches = entry.kind === 'domain' ? matchesDomain : matchesAddress
  return keys.some((key) => matches(entry.value, key))
}

export function firstMatch(entries: BlocklistEntry[], keys: UrlKey[]): BlocklistEntry | undefined {
  return entries.find((entry) => entry.state === 'active' && entryMatches(entry, keys))
}

export interface BlocklistMatcher {
  match(keys: UrlKey[]): Promise<BlocklistEntry | undefined>
}

export function cachedMatcher(
  load: () => Promise<BlocklistEntry[]>,
  cacheSeconds: number,
  now: () => number,
): BlocklistMatcher {
  let cached: { entries: BlocklistEntry[]; loadedAt: number } | undefined
  return {
    async match(keys) {
      if (!cached || now() - cached.loadedAt >= cacheSeconds * 1000) {
        const loadedAt = now()
        cached = { entries: await load(), loadedAt }
      }
      return firstMatch(cached.entries, keys)
    },
  }
}
