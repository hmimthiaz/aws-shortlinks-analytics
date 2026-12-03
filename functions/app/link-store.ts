import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { z } from 'zod'
import { linkKey, type LinkItem, type LinkStatus } from '../../src/shared/link-item.js'
import { generateCode, RESERVED_CODES } from '../../src/shared/link-code.js'
import { deriveStatus, FLAG_NAMES, flagsOf, type LinkFlags } from '../../src/shared/link-state.js'
import { linkIndexKey } from '../../src/shared/table-keys.js'
import type { DocSend } from './dynamo.js'

export const PAGE_ITEMS = 100
export const PAGE_BYTES = 1_000_000
export const SCAN_CALLS = 5
export const CODE_ATTEMPTS = 5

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
}

export interface LinkPatch {
  destination?: string
  redirectChain?: string[]
  lastCheckedAt?: string
  disabled?: boolean
}

const TOGGLE_FLAGS = ['ownerDisabled', 'adminDisabled'] as const

export type CreateResult =
  { ok: true; link: LinkView } | { ok: false; reason: 'code_taken' | 'code_generation_failed' }
export type UpdateResult =
  { ok: true; link: LinkView } | { ok: false; reason: 'not_found' | 'link_removed' }

export interface CreateInput {
  code?: string
  destination: string
  redirectChain: string[]
  lastCheckedAt: string
  ownerId: string
  now: string
}

export interface LinkStore {
  create(input: CreateInput): Promise<CreateResult>
  get(code: string): Promise<LinkView | undefined>
  list(startKey?: TableKey): Promise<{ links: LinkView[]; nextKey?: TableKey }>
  update(
    code: string,
    patch: LinkPatch,
    owners: readonly string[],
    now: string,
  ): Promise<UpdateResult>
  remove(code: string, now: string): Promise<UpdateResult>
}

export function toView(item: Record<string, unknown>): LinkView {
  const view = { ...item }
  delete view.pk
  delete view.sk
  delete view.gsi1pk
  delete view.gsi1sk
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

function checkedFields(patch: LinkPatch, values: Record<string, unknown>): string {
  let expression = ''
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

export function dynamoLinkStore(
  tableName: string,
  send: DocSend,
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
  ): Promise<UpdateResult> {
    const current = await getItem(code)
    if (!current) return { ok: false, reason: 'not_found' }
    if (current.status === 'removed') return { ok: false, reason: 'link_removed' }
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
    let expression = 'SET updatedAt = :now'
    if (patch.destination !== undefined) {
      expression += ', destination = :destination'
      values[':destination'] = patch.destination
      expression += checkedFields(patch, values)
    }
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
    return guardedUpdate(
      {
        TableName: tableName,
        Key: linkKey(code),
        UpdateExpression: expression,
        ConditionExpression: condition,
        ExpressionAttributeNames: { '#s': 'status' },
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
      throw error
    }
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

    async update(code, patch, owners, now) {
      if (patch.disabled !== undefined) {
        return setFlag(code, { ...patch, disabled: patch.disabled }, owners, now)
      }
      let expression = 'SET updatedAt = :now'
      const values: Record<string, unknown> = { ':now': now, ':removed': 'removed' }
      if (patch.destination !== undefined) {
        expression += ', destination = :destination'
        values[':destination'] = patch.destination
        expression += checkedFields(patch, values)
      }
      return guardedUpdate(
        {
          TableName: tableName,
          Key: linkKey(code),
          UpdateExpression: expression,
          ConditionExpression: 'attribute_exists(pk) AND #s <> :removed',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
        },
        code,
      )
    },

    async remove(code, now) {
      return guardedUpdate(
        {
          TableName: tableName,
          Key: linkKey(code),
          UpdateExpression:
            'SET #s = :removed, updatedAt = :now REMOVE destination, ownerId, disabledReason, ' +
            'ownerDisabled, adminDisabled, safetyDisabled, deletedAt, redirectChain, ' +
            'lastCheckedAt, lastClickedOn, destinationEditedAt, gsi1pk, gsi1sk',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: { ':removed': 'removed', ':now': now },
          ReturnValues: 'ALL_NEW',
        },
        code,
      )
    },
  }
}
