import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import {
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { z } from 'zod'
import { linkKey, type LinkItem, type LinkStatus } from '../../src/shared/link-item.js'
import { generateCode, RESERVED_CODES } from '../../src/shared/link-code.js'
import { deriveStatus, FLAG_NAMES, flagsOf, type LinkFlags } from '../../src/shared/link-state.js'
import {
  ALL_LINKS_INDEX,
  allLinksIndexKey,
  INDEX_NAME,
  linkIndexKey,
} from '../../src/shared/table-keys.js'
import { searchText } from '../../src/shared/search.js'
import { DAY_MS } from '../../src/shared/time.js'
import type { DocSend } from './dynamo.js'
import type { AllLinksPageKey, IndexPageKey } from './index-cursor.js'
import { andFilters, queryBatch, searchFilter, type Filter } from './list-query.js'

export const PAGE_ITEMS = 100
const PAGE_BYTES = 1_000_000
const SCAN_CALLS = 5
const CODE_ATTEMPTS = 5

export type TableKey = { pk: string; sk: string }

export interface LinkView extends Pick<
  LinkFlags,
  'ownerDisabled' | 'adminDisabled' | 'safetyDisabled' | 'deletedAt'
> {
  code: string
  status: LinkStatus
  createdAt: string
  updatedAt?: string
  destination?: string
  redirectChain?: string[]
  lastCheckedAt?: string
  ownerId?: string
  disabledReason?: string
  destinationEditedAt?: string
  restoreUntil?: string
  clicks?: number
}

export interface LinkPatch {
  destination?: string
  redirectChain?: string[]
  lastCheckedAt?: string
  disabled?: boolean
}

// Conditions added to a member's own write: the owner, no lock, and the edit cooldown.
export interface MemberGuard {
  owner: string
  // ISO time; set when the write changes the destination.
  cutoff?: string
}

const TOGGLE_FLAGS = ['ownerDisabled', 'adminDisabled'] as const

type CreateResult =
  { ok: true; link: LinkView } | { ok: false; reason: 'code_taken' | 'code_generation_failed' }
export type UpdateResult =
  { ok: true; link: LinkView } | { ok: false; reason: 'not_found' | 'link_removed' | 'conflict' }

interface CreateInput {
  code?: string
  destination: string
  redirectChain: string[]
  lastCheckedAt: string
  ownerId: string
  now: string
}

export const LINK_FILTERS = ['active', 'paused', 'hold', 'admin', 'removed'] as const
export type LinkFilter = (typeof LINK_FILTERS)[number]

export interface LinkListOptions {
  status?: LinkFilter
  q?: string
  deleted?: boolean
}

const OWNER_KEY_NAMES = ['pk', 'sk', 'gsi1pk', 'gsi1sk'] as const
const ALL_KEY_NAMES = ['pk', 'sk', 'gsi2pk', 'gsi2sk'] as const

const STATUS_EXPRESSIONS: Record<LinkFilter, string> = {
  active: '#s = :active',
  paused:
    '#s = :disabled AND attribute_not_exists(safetyDisabled) AND attribute_not_exists(adminDisabled) AND attribute_not_exists(deletedAt)',
  hold: 'attribute_exists(safetyDisabled) AND attribute_not_exists(deletedAt)',
  admin:
    'attribute_exists(adminDisabled) AND attribute_not_exists(safetyDisabled) AND attribute_not_exists(deletedAt)',
  removed:
    '#s = :removed AND attribute_not_exists(deletedAt) AND attribute_not_exists(safetyDisabled) AND attribute_not_exists(adminDisabled)',
}

const STATUS_VALUES: Partial<Record<LinkFilter, Record<string, string>>> = {
  active: { ':active': 'active' },
  paused: { ':disabled': 'disabled' },
  removed: { ':removed': 'removed' },
}

function statusFilter(status: LinkFilter | undefined): Filter | undefined {
  if (status === undefined) return undefined
  const values = STATUS_VALUES[status]
  return {
    expression: STATUS_EXPRESSIONS[status],
    ...(values ? { names: { '#s': 'status' }, values } : {}),
  }
}

export interface LinkStore {
  create(input: CreateInput): Promise<CreateResult>
  get(code: string): Promise<LinkView | undefined>
  list(startKey?: TableKey): Promise<{ links: LinkView[]; nextKey?: TableKey }>
  listByOwner(
    ownerId: string,
    startKey?: IndexPageKey,
  ): Promise<{ links: LinkView[]; nextKey?: IndexPageKey }>
  ownerLinks(
    ownerId: string,
    options: LinkListOptions,
    startKey?: IndexPageKey,
  ): Promise<{ links: LinkView[]; nextKey?: IndexPageKey }>
  allLinks(
    options: Omit<LinkListOptions, 'deleted'>,
    startKey?: AllLinksPageKey,
  ): Promise<{ links: LinkView[]; nextKey?: AllLinksPageKey }>
  update(
    code: string,
    patch: LinkPatch,
    owners: readonly string[],
    now: string,
    guard?: MemberGuard,
  ): Promise<UpdateResult>
  clearSafety(code: string, link: LinkView, now: string): Promise<UpdateResult>
  softDelete(code: string, now: string, owner?: string): Promise<UpdateResult>
  restore(code: string, link: LinkView, now: number, owner?: string): Promise<UpdateResult>
}

export interface LinkStoreLimits {
  deletedLinkRecoveryDays: number
}

const LOCK_CLAUSE =
  ' AND attribute_not_exists(safetyDisabled) AND attribute_not_exists(adminDisabled)'
const COOLDOWN_CLAUSE =
  ' AND (attribute_not_exists(destinationEditedAt) OR destinationEditedAt <= :cutoff)'

function toView(item: Record<string, unknown>): LinkView {
  const view = { ...item }
  delete view.pk
  delete view.sk
  delete view.gsi1pk
  delete view.gsi1sk
  delete view.purging
  delete view.search
  delete view.gsi2pk
  delete view.gsi2sk
  return view as unknown as LinkView
}

export function encodeCursor(key: TableKey): string {
  return Buffer.from(JSON.stringify({ pk: key.pk, sk: key.sk })).toString('base64url')
}

const cursorSchema = z.strictObject({
  pk: z.string().min(1).max(200),
  sk: z.string().min(1).max(100),
})

// base64url of the longest key JSON: 300 key characters at up to 6 bytes each (\u escapes) plus 17.
const MAX_CURSOR_TEXT = 2423

export function decodeCursor(text: string): TableKey | undefined {
  if (text.length > MAX_CURSOR_TEXT || !/^[A-Za-z0-9_-]+$/.test(text)) return undefined
  let json: unknown
  try {
    json = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
  const parsed = cursorSchema.safeParse(json)
  return parsed.success ? parsed.data : undefined
}

function viewFlags(link: LinkView): LinkFlags {
  return flagsOf({ ...link, pk: linkKey(link.code).pk, sk: 'LINK' })
}

export function linkIndexFields(
  code: string,
  destination: string | undefined,
  createdAt: string,
): { search: string; gsi2pk: 'LINK'; gsi2sk: string } {
  return { search: searchText(code, destination), ...allLinksIndexKey(createdAt, code) }
}

function destinationFields(
  code: string,
  patch: LinkPatch,
  values: Record<string, unknown>,
  names: Record<string, string>,
): string {
  if (patch.destination === undefined) return ''
  // search is a DynamoDB reserved word, so it goes through a name placeholder.
  names['#search'] = 'search'
  values[':destination'] = patch.destination
  values[':search'] = searchText(code, patch.destination)
  let expression = ', destination = :destination, destinationEditedAt = :now, #search = :search'
  if (patch.redirectChain !== undefined) {
    expression += ', redirectChain = :chain'
    values[':chain'] = patch.redirectChain
  }
  if (patch.lastCheckedAt !== undefined) {
    expression += ', lastCheckedAt = :checked'
    values[':checked'] = patch.lastCheckedAt
  }
  return expression
}

function cooldownClause(
  patch: LinkPatch,
  guard: MemberGuard | undefined,
  values: Record<string, unknown>,
): string {
  if (patch.destination === undefined || guard?.cutoff === undefined) return ''
  values[':cutoff'] = guard.cutoff
  return COOLDOWN_CLAUSE
}

export function dynamoLinkStore(
  tableName: string,
  send: DocSend,
  limits: LinkStoreLimits,
  newCode: () => string = generateCode,
): LinkStore {
  async function put(code: string, input: CreateInput): Promise<LinkView | undefined> {
    const { destination, redirectChain, lastCheckedAt, ownerId, now } = input
    const item = {
      ...linkKey(code),
      code,
      destination,
      redirectChain,
      lastCheckedAt,
      status: 'active',
      ownerId,
      createdAt: now,
      ...linkIndexKey(ownerId, now, code),
      ...linkIndexFields(code, destination, now),
    }
    try {
      await send(
        new PutCommand({
          TableName: tableName,
          Item: item,
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      )
      return toView(item)
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return undefined
      throw error
    }
  }

  async function getItem(code: string): Promise<LinkItem | undefined> {
    const out = await send(
      new GetCommand({ TableName: tableName, Key: linkKey(code), ConsistentRead: true }),
    )
    return out.Item as LinkItem | undefined
  }

  async function get(code: string): Promise<LinkView | undefined> {
    const item = await getItem(code)
    return item ? toView(item as unknown as Record<string, unknown>) : undefined
  }

  async function setFlag(
    code: string,
    patch: LinkPatch & { disabled: boolean },
    owners: readonly string[],
    now: string,
    guard: MemberGuard | undefined,
  ): Promise<UpdateResult> {
    const current = await getItem(code)
    if (!current) return { ok: false, reason: 'not_found' }
    if (current.status === 'removed') return { ok: false, reason: 'link_removed' }
    if (guard && current.ownerId !== guard.owner) return { ok: false, reason: 'not_found' }
    if (guard && (current.safetyDisabled || current.adminDisabled)) {
      return { ok: false, reason: 'conflict' }
    }
    const flag = owners.includes(current.ownerId ?? '') ? 'ownerDisabled' : 'adminDisabled'
    const next: LinkFlags = { ...flagsOf(current) }
    if (patch.disabled) next[flag] = true
    else delete next[flag]
    const stored = (name: keyof LinkFlags): boolean => current[name] !== undefined
    const values: Record<string, unknown> = {
      ':now': now,
      ':removed': 'removed',
      ':status': deriveStatus(next),
    }
    const names: Record<string, string> = { '#s': 'status' }
    let expression = 'SET updatedAt = :now' + destinationFields(code, patch, values, names)
    expression += ', #s = :status'
    for (const name of TOGGLE_FLAGS) {
      if (next[name] !== undefined && !stored(name)) {
        expression += `, ${name} = :true`
        values[':true'] = true
      }
    }
    expression += ' REMOVE disabledReason'
    for (const name of TOGGLE_FLAGS) {
      if (stored(name) && next[name] === undefined) expression += `, ${name}`
    }
    let condition = 'attribute_exists(pk) AND #s <> :removed'
    for (const name of FLAG_NAMES) {
      condition += stored(name)
        ? ` AND attribute_exists(${name})`
        : ` AND attribute_not_exists(${name})`
    }
    if (current.ownerId !== undefined) {
      condition += ' AND ownerId = :owner'
      values[':owner'] = current.ownerId
    } else {
      condition += ' AND attribute_not_exists(ownerId)'
    }
    condition += cooldownClause(patch, guard, values)
    return guardedUpdate(
      {
        TableName: tableName,
        Key: linkKey(code),
        UpdateExpression: expression,
        ConditionExpression: condition,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValues: 'ALL_NEW',
      },
      code,
    )
  }

  async function guardedUpdate(
    input: ConstructorParameters<typeof UpdateCommand>[0],
    code: string,
  ): Promise<UpdateResult> {
    try {
      const out = await send(new UpdateCommand(input))
      return { ok: true, link: toView(out.Attributes ?? {}) }
    } catch (error) {
      if (!(error instanceof ConditionalCheckFailedException)) throw error
      const current = await get(code)
      if (!current) return { ok: false, reason: 'not_found' }
      if (current.status === 'removed') return { ok: false, reason: 'link_removed' }
      return { ok: false, reason: 'conflict' }
    }
  }

  function ownerClause(owner: string | undefined, values: Record<string, unknown>): string {
    if (owner === undefined) return ''
    values[':owner'] = owner
    return ' AND ownerId = :owner'
  }

  return {
    async create(input) {
      const { code } = input
      if (code !== undefined) {
        const link = await put(code, input)
        return link ? { ok: true, link } : { ok: false, reason: 'code_taken' }
      }
      for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt += 1) {
        const candidate = newCode()
        if (RESERVED_CODES.has(candidate)) continue
        const link = await put(candidate, input)
        if (link) return { ok: true, link }
      }
      return { ok: false, reason: 'code_generation_failed' }
    },

    get,

    async list(startKey) {
      const links: LinkView[] = []
      let bytes = 0
      let cursor: Record<string, unknown> | undefined = startKey
      for (let calls = 0; calls < SCAN_CALLS; calls += 1) {
        const out = await send(
          new ScanCommand({
            TableName: tableName,
            FilterExpression: 'sk = :link',
            ExpressionAttributeValues: { ':link': 'LINK' },
            Limit: PAGE_ITEMS - links.length,
            ...(cursor ? { ExclusiveStartKey: cursor } : {}),
          }),
        )
        for (const item of out.Items ?? []) {
          const view = toView(item)
          const size = Buffer.byteLength(JSON.stringify(view))
          if (links.length > 0 && bytes + size > PAGE_BYTES) {
            const last = links[links.length - 1]!
            return { links, nextKey: linkKey(last.code) }
          }
          links.push(view)
          bytes += size
        }
        if (!out.LastEvaluatedKey) return { links }
        cursor = out.LastEvaluatedKey
        if (links.length >= PAGE_ITEMS) break
      }
      return { links, nextKey: cursor as TableKey }
    },

    async listByOwner(ownerId, startKey) {
      const out = await send(
        new QueryCommand({
          TableName: tableName,
          IndexName: INDEX_NAME,
          KeyConditionExpression: 'gsi1pk = :pk',
          ExpressionAttributeValues: { ':pk': linkIndexKey(ownerId, '', '').gsi1pk },
          ScanIndexForward: false,
          Limit: PAGE_ITEMS,
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
      )
      const nextKey = out.LastEvaluatedKey as IndexPageKey | undefined
      return { links: (out.Items ?? []).map(toView), ...(nextKey ? { nextKey } : {}) }
    },

    async ownerLinks(ownerId, options, startKey) {
      const deleted = options.deleted
        ? 'attribute_exists(deletedAt)'
        : 'attribute_not_exists(deletedAt)'
      const { items, nextKey } = await queryBatch(
        send,
        {
          TableName: tableName,
          IndexName: INDEX_NAME,
          KeyConditionExpression: 'gsi1pk = :pk',
          ExpressionAttributeValues: { ':pk': linkIndexKey(ownerId, '', '').gsi1pk },
          ScanIndexForward: false,
        },
        andFilters({ expression: deleted }, statusFilter(options.status), searchFilter(options.q)),
        OWNER_KEY_NAMES,
        startKey && { ...startKey },
      )
      return {
        links: items.map(toView),
        ...(nextKey ? { nextKey: nextKey as unknown as IndexPageKey } : {}),
      }
    },

    async allLinks(options, startKey) {
      const { items, nextKey } = await queryBatch(
        send,
        {
          TableName: tableName,
          IndexName: ALL_LINKS_INDEX,
          KeyConditionExpression: 'gsi2pk = :pk',
          ExpressionAttributeValues: { ':pk': allLinksIndexKey('', '').gsi2pk },
          ScanIndexForward: false,
        },
        andFilters(statusFilter(options.status), searchFilter(options.q)),
        ALL_KEY_NAMES,
        startKey && { ...startKey },
      )
      return {
        links: items.map(toView),
        ...(nextKey ? { nextKey: nextKey as unknown as AllLinksPageKey } : {}),
      }
    },

    async update(code, patch, owners, now, guard) {
      if (patch.disabled !== undefined) {
        return setFlag(code, { ...patch, disabled: patch.disabled }, owners, now, guard)
      }
      const values: Record<string, unknown> = { ':now': now, ':removed': 'removed' }
      const names: Record<string, string> = { '#s': 'status' }
      const expression = 'SET updatedAt = :now' + destinationFields(code, patch, values, names)
      let condition = 'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(deletedAt)'
      if (guard) condition += ownerClause(guard.owner, values) + LOCK_CLAUSE
      condition += cooldownClause(patch, guard, values)
      return guardedUpdate(
        {
          TableName: tableName,
          Key: linkKey(code),
          UpdateExpression: expression,
          ConditionExpression: condition,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
        },
        code,
      )
    },

    async clearSafety(code, link, now) {
      return guardedUpdate(
        {
          TableName: tableName,
          Key: linkKey(code),
          UpdateExpression: 'SET #s = :status, updatedAt = :now REMOVE safetyDisabled',
          ConditionExpression:
            'attribute_exists(safetyDisabled) AND #s <> :removed AND ' +
            'safetyDisabled.#src <> :blocklist',
          ExpressionAttributeNames: { '#s': 'status', '#src': 'source' },
          ExpressionAttributeValues: {
            ':status': deriveStatus({ ...viewFlags(link), safetyDisabled: undefined }),
            ':now': now,
            ':removed': 'removed',
            ':blocklist': 'blocklist',
          },
          ReturnValues: 'ALL_NEW',
        },
        code,
      )
    },

    async softDelete(code, now, owner) {
      const values: Record<string, unknown> = {
        ':now': now,
        ':disabled': 'disabled',
        ':removed': 'removed',
      }
      let condition = 'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(deletedAt)'
      if (owner !== undefined) condition += ownerClause(owner, values) + LOCK_CLAUSE
      return guardedUpdate(
        {
          TableName: tableName,
          Key: linkKey(code),
          UpdateExpression: 'SET deletedAt = :now, #s = :disabled, updatedAt = :now',
          ConditionExpression: condition,
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
        },
        code,
      )
    },

    async restore(code, link, now, owner) {
      const nowIso = new Date(now).toISOString()
      const cutoff = new Date(now - limits.deletedLinkRecoveryDays * DAY_MS).toISOString()
      const values: Record<string, unknown> = {
        ':status': deriveStatus({ ...viewFlags(link), deletedAt: undefined }),
        ':now': nowIso,
        ':deletedAt': link.deletedAt,
        ':cutoff': cutoff,
      }
      let condition =
        'deletedAt = :deletedAt AND deletedAt > :cutoff AND attribute_not_exists(purging)'
      for (const name of FLAG_NAMES) {
        if (name === 'deletedAt' || name === 'purging') continue
        condition +=
          link[name] === undefined
            ? ` AND attribute_not_exists(${name})`
            : ` AND attribute_exists(${name})`
      }
      condition += ownerClause(owner, values)
      return guardedUpdate(
        {
          TableName: tableName,
          Key: linkKey(code),
          UpdateExpression: 'REMOVE deletedAt SET #s = :status, updatedAt = :now',
          ConditionExpression: condition,
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
        },
        code,
      )
    },
  }
}
