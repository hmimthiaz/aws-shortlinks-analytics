import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { z } from 'zod'
import { linkKey, type LinkStatus } from '../../src/shared/link-item.js'
import { generateCode, RESERVED_CODES } from '../../src/shared/link-code.js'
import type { DocSend } from './dynamo.js'

export const PAGE_ITEMS = 100
export const PAGE_BYTES = 1_000_000
export const SCAN_CALLS = 5
export const CODE_ATTEMPTS = 5

export type TableKey = { pk: string; sk: string }

export interface LinkView {
  code: string
  status: LinkStatus
  createdAt: string
  updatedAt?: string
  destination?: string
  ownerId?: string
  disabledReason?: string
}

export interface LinkPatch {
  destination?: string
  status?: 'active' | 'disabled'
}

export type CreateResult =
  { ok: true; link: LinkView } | { ok: false; reason: 'code_taken' | 'code_generation_failed' }
export type UpdateResult =
  { ok: true; link: LinkView } | { ok: false; reason: 'not_found' | 'link_removed' }

export interface LinkStore {
  create(input: {
    code?: string
    destination: string
    ownerId: string
    now: string
  }): Promise<CreateResult>
  get(code: string): Promise<LinkView | undefined>
  list(startKey?: TableKey): Promise<{ links: LinkView[]; nextKey?: TableKey }>
  update(code: string, patch: LinkPatch, now: string): Promise<UpdateResult>
  remove(code: string, now: string): Promise<UpdateResult>
}

export function toView(item: Record<string, unknown>): LinkView {
  const view = { ...item }
  delete view.pk
  delete view.sk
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

export function dynamoLinkStore(
  tableName: string,
  send: DocSend,
  newCode: () => string = generateCode,
): LinkStore {
  async function put(
    code: string,
    destination: string,
    ownerId: string,
    now: string,
  ): Promise<LinkView | undefined> {
    const item = {
      ...linkKey(code),
      code,
      destination,
      status: 'active',
      ownerId,
      createdAt: now,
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

  async function get(code: string): Promise<LinkView | undefined> {
    const out = await send(
      new GetCommand({ TableName: tableName, Key: linkKey(code), ConsistentRead: true }),
    )
    return out.Item ? toView(out.Item) : undefined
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
    async create({ code, destination, ownerId, now }) {
      if (code !== undefined) {
        const link = await put(code, destination, ownerId, now)
        return link ? { ok: true, link } : { ok: false, reason: 'code_taken' }
      }
      for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt += 1) {
        const candidate = newCode()
        if (RESERVED_CODES.has(candidate)) continue
        const link = await put(candidate, destination, ownerId, now)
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

    async update(code, patch, now) {
      let expression = 'SET updatedAt = :now'
      const values: Record<string, unknown> = { ':now': now, ':removed': 'removed' }
      if (patch.destination !== undefined) {
        expression += ', destination = :destination'
        values[':destination'] = patch.destination
      }
      if (patch.status !== undefined) {
        expression += ', #s = :status'
        values[':status'] = patch.status
        if (patch.status === 'disabled') {
          expression += ', disabledReason = :reason'
          values[':reason'] = 'admin'
        }
      }
      if (patch.status === 'active') expression += ' REMOVE disabledReason'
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
            'SET #s = :removed, updatedAt = :now REMOVE destination, ownerId, disabledReason',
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
