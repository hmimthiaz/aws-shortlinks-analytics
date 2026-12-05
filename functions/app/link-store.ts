import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { linkKey, type LinkItem, type LinkStatus } from '../../src/shared/link-item.js'
import { RESERVED_CODES } from '../../src/shared/link-code.js'
import { deriveStatus, FLAG_NAMES, flagsOf, type LinkFlags } from '../../src/shared/link-state.js'
import {
  ALL_LINKS_INDEX,
  allLinksIndexKey,
  INDEX_NAME,
  linkIndexKey,
} from '../../src/shared/table-keys.js'
import { searchText } from '../../src/shared/search.js'
import { DAY_MS } from '../../src/shared/time.js'
import { ignoreConditionFailed, type DocSend } from './dynamo.js'
import type { AllLinksPageKey, IndexPageKey } from './index-cursor.js'
import { andFilters, queryBatch, searchFilter, type Filter } from './list-query.js'

export const PAGE_ITEMS = 100
const CODE_ATTEMPTS = 5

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
  destinationEditedAt?: string
  restoreUntil?: string
  deletedBy?: 'admin'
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
// Only All links filters on deletion; a member's own list has its own deleted switch.
export const ALL_LINK_FILTERS = [...LINK_FILTERS, 'deleted'] as const
type LinkFilter = (typeof LINK_FILTERS)[number]
type AllLinkFilter = (typeof ALL_LINK_FILTERS)[number]

interface LinkListOptions {
  status?: LinkFilter
  q?: string
  deleted?: boolean
  limit?: number
}

const OWNER_KEY_NAMES = ['pk', 'sk', 'gsi1pk', 'gsi1sk'] as const
const ALL_KEY_NAMES = ['pk', 'sk', 'gsi2pk', 'gsi2sk'] as const

const STATUS_EXPRESSIONS: Record<AllLinkFilter, string> = {
  active: '#s = :active',
  paused:
    '#s = :disabled AND attribute_not_exists(safetyDisabled) AND attribute_not_exists(adminDisabled) AND attribute_not_exists(deletedAt)',
  hold: 'attribute_exists(safetyDisabled) AND attribute_not_exists(deletedAt)',
  admin:
    'attribute_exists(adminDisabled) AND attribute_not_exists(safetyDisabled) AND attribute_not_exists(deletedAt)',
  removed:
    '#s = :removed AND attribute_not_exists(deletedAt) AND attribute_not_exists(safetyDisabled) AND attribute_not_exists(adminDisabled)',
  deleted: 'attribute_exists(deletedAt)',
}

const STATUS_VALUES: Partial<Record<AllLinkFilter, Record<string, string>>> = {
  active: { ':active': 'active' },
  paused: { ':disabled': 'disabled' },
  removed: { ':removed': 'removed' },
}

function statusFilter(status: AllLinkFilter | undefined): Filter | undefined {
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
  ownerLinks(
    ownerId: string,
    options: LinkListOptions,
    startKey?: IndexPageKey,
  ): Promise<{ links: LinkView[]; nextKey?: IndexPageKey }>
  ownerCounts(ownerId: string): Promise<{ active: number; deleted: number }>
  allLinks(
    options: { status?: AllLinkFilter; q?: string },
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
  // owner set: a member deleting their own link. removedByAdmin: the admin removing someone else's.
  softDelete(
    code: string,
    now: string,
    owner?: string,
    removedByAdmin?: boolean,
  ): Promise<UpdateResult>
  restore(code: string, link: LinkView, now: number, owner?: string): Promise<UpdateResult>
  // Marks a link its owner already deleted as removed by the admin, keeping its deletion time.
  markRemovedByAdmin(code: string, deletedAt: string): Promise<UpdateResult>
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
  newCode: () => string,
  isBlocked: (code: string) => boolean,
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
    const flag = owners.some((owner) => owner === current.ownerId)
      ? 'ownerDisabled'
      : 'adminDisabled'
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
    const cleared = TOGGLE_FLAGS.filter((name) => stored(name) && next[name] === undefined)
    if (cleared.length > 0) expression += ` REMOVE ${cleared.join(', ')}`
    let condition = 'attribute_exists(pk) AND #s <> :removed'
    for (const name of FLAG_NAMES) {
      condition += stored(name)
        ? ` AND attribute_exists(${name})`
        : ` AND attribute_not_exists(${name})`
    }
    condition += ' AND ownerId = :owner'
    values[':owner'] = current.ownerId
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
      ignoreConditionFailed(error)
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
        if (RESERVED_CODES.has(candidate) || isBlocked(candidate)) continue
        const link = await put(candidate, input)
        if (link) return { ok: true, link }
      }
      return { ok: false, reason: 'code_generation_failed' }
    },

    get,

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
        options.limit,
      )
      return {
        links: items.map(toView),
        ...(nextKey ? { nextKey: nextKey as unknown as IndexPageKey } : {}),
      }
    },

    async ownerCounts(ownerId) {
      const counts = { active: 0, deleted: 0 }
      let startKey: Record<string, unknown> | undefined
      do {
        const out = await send(
          new QueryCommand({
            TableName: tableName,
            IndexName: INDEX_NAME,
            KeyConditionExpression: 'gsi1pk = :pk',
            ExpressionAttributeValues: { ':pk': linkIndexKey(ownerId, '', '').gsi1pk },
            ProjectionExpression: 'deletedAt',
            ...(startKey ? { ExclusiveStartKey: startKey } : {}),
          }),
        )
        for (const item of out.Items ?? []) {
          if (item.deletedAt === undefined) counts.active++
          else counts.deleted++
        }
        startKey = out.LastEvaluatedKey
      } while (startKey)
      return counts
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

    async softDelete(code, now, owner, removedByAdmin = false) {
      const values: Record<string, unknown> = {
        ':now': now,
        ':disabled': 'disabled',
        ':removed': 'removed',
      }
      let condition = 'attribute_exists(pk) AND #s <> :removed AND attribute_not_exists(deletedAt)'
      let update = 'SET deletedAt = :now, #s = :disabled, updatedAt = :now'
      if (owner !== undefined) condition += ownerClause(owner, values) + LOCK_CLAUSE
      if (removedByAdmin) {
        update += ', deletedBy = :admin'
        values[':admin'] = 'admin'
      }
      return guardedUpdate(
        {
          TableName: tableName,
          Key: linkKey(code),
          UpdateExpression: update,
          ConditionExpression: condition,
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
        },
        code,
      )
    },

    async markRemovedByAdmin(code, deletedAt) {
      return guardedUpdate(
        {
          TableName: tableName,
          Key: linkKey(code),
          UpdateExpression: 'SET deletedBy = :admin',
          ConditionExpression:
            'deletedAt = :deletedAt AND attribute_not_exists(deletedBy) AND #s <> :removed',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: {
            ':admin': 'admin',
            ':deletedAt': deletedAt,
            ':removed': 'removed',
          },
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
      if (owner !== undefined) condition += ' AND attribute_not_exists(deletedBy)'
      condition += ownerClause(owner, values)
      return guardedUpdate(
        {
          TableName: tableName,
          Key: linkKey(code),
          UpdateExpression: 'REMOVE deletedAt, deletedBy SET #s = :status, updatedAt = :now',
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
