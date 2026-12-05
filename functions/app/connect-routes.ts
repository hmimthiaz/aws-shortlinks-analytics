import { randomBytes } from 'node:crypto'
import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb'
import { z } from 'zod'
import {
  CODE_TTL_MS,
  hashSecret,
  mcpIssuer,
  REQUEST_ID_PATTERN,
  UNEXCHANGED_GRANT_MS,
  type GrantItem,
  type PendingRequest,
} from '../../src/shared/mcp-oauth.js'
import { pendingRequestKey } from '../../src/shared/mcp-table-keys.js'
import type { RuntimeSettings } from '../../src/shared/settings.js'
import {
  authCodeKey,
  blockByEmailKey,
  blockBySubKey,
  GRANT_SLOT_PREFIX,
  grantIndexKey,
  grantKey,
  grantSlotKey,
  memberPartition,
  type ItemKey,
} from '../../src/shared/table-keys.js'
import type { ApiRequest, Routes } from './api.js'
import type { DocSend } from './dynamo.js'
import {
  grantFenced,
  memberUnchangedCheck,
  type GrantStore,
  type GrantView,
} from './grant-store.js'
import { errorResult, json, type Result } from './http.js'
import type { MemberItem, MemberStore } from './member-store.js'

export interface ConnectDeps {
  settings: RuntimeSettings & { mcp: NonNullable<RuntimeSettings['mcp']> }
  members: Pick<MemberStore, 'get'>
  grants: Pick<GrantStore, 'listForMember' | 'revoke'>
  // The data table: members, blocks, grant slots, grants and codes.
  tableName: string
  // The MCP table: pending sign-in requests.
  mcpTableName: string
  send: DocSend
  now: () => number
}

interface Slot {
  n: number
  grantId: string
}

interface ReadPhase {
  pending: PendingRequest
  member: MemberItem
  slots: Slot[]
  grants: Map<string, GrantItem>
}

interface Choice {
  n: number
  seen?: Slot
  oldGrant?: GrantItem
}

const CONNECT_PATH = /^\/api\/connect\/([^/]*)$/
const APPS_PATH = /^\/api\/(?:account|admin\/members\/(\d{1,255}))\/apps(?:\/([^/]*))?$/
const ADMIN_APPS_PATH = /^\/api\/admin\/members\/[^/]*\/apps(?:\/|$)/
const GRANT_ID = /^[A-Za-z0-9_-]{22}$/
const BATCH_ROUNDS = 5
const MAX_RETRIES = 2
const RECLAIM_INDEX = 7
const THROTTLED_CODES = new Set(['ThrottlingError', 'ProvisionedThroughputExceeded'])
const THROTTLED_ERRORS = new Set([
  'ThrottlingException',
  'ProvisionedThroughputExceededException',
  'RequestLimitExceeded',
])

const approveBody = z.strictObject({ approve: z.boolean() })

const notFound = (): Result => errorResult(404, 'request_not_found')
const notApproved = (): Result => errorResult(403, 'not_approved')
const busy = (): Result => errorResult(503, 'busy', 'Busy, try later.')
const ttlOf = (ms: number): number => Math.ceil(ms / 1000)

class Outcome extends Error {
  constructor(readonly result: Result) {
    super('connect outcome')
  }
}

function withParams(redirectUri: string, params: Record<string, string | undefined>): string {
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) query.append(name, value)
  }
  return `${redirectUri}${redirectUri.includes('?') ? '&' : '?'}${query.toString()}`
}

export function createConnectRoutes(deps: ConnectDeps): Routes {
  const { settings, members, grants, tableName, mcpTableName, send } = deps
  const issuer = mcpIssuer(settings.mcp.host)
  const limit = settings.limits.mcpConnectionsPerMember
  const connectionLimit = (): Result =>
    errorResult(
      409,
      'connection_limit',
      `You already have ${limit} connected apps. Disconnect one in Account first.`,
    )

  async function readPending(id: string): Promise<PendingRequest> {
    const out = await send(
      new GetCommand({ TableName: mcpTableName, Key: pendingRequestKey(id), ConsistentRead: true }),
    )
    const pending = out.Item as PendingRequest | undefined
    if (!pending || pending.expiresAt <= deps.now()) throw new Outcome(notFound())
    return pending
  }

  async function readSlots(sub: string): Promise<Slot[]> {
    const out = await send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :slot)',
        ExpressionAttributeValues: { ':pk': memberPartition(sub), ':slot': GRANT_SLOT_PREFIX },
        ConsistentRead: true,
      }),
    )
    return (out.Items ?? []).map((item) => ({
      n: Number((item.sk as string).slice(GRANT_SLOT_PREFIX.length)),
      grantId: item.grantId as string,
    }))
  }

  async function readGrants(slots: Slot[]): Promise<Map<string, GrantItem>> {
    const found = new Map<string, GrantItem>()
    let keys: Record<string, unknown>[] = [...new Set(slots.map((s) => s.grantId))].map(
      (grantId) => ({ ...grantKey(grantId) }),
    )
    for (let round = 0; keys.length > 0; round++) {
      if (round === BATCH_ROUNDS) throw new Outcome(busy())
      const out = await send(
        new BatchGetCommand({
          RequestItems: { [tableName]: { Keys: keys, ConsistentRead: true } },
        }),
      )
      for (const item of out.Responses?.[tableName] ?? []) {
        found.set(item.pk as string, item as unknown as GrantItem)
      }
      keys = out.UnprocessedKeys?.[tableName]?.Keys ?? []
    }
    return found
  }

  async function readPhase(id: string, sub: string): Promise<ReadPhase> {
    const pending = await readPending(id)
    const member = await members.get(sub)
    if (!member || member.status !== 'active') throw new Outcome(notApproved())
    const slots = await readSlots(sub)
    return { pending, member, slots, grants: await readGrants(slots) }
  }

  function choose({ pending, member, slots, grants }: ReadPhase): Choice | undefined {
    const now = deps.now()
    const grantOf = (slot: Slot) => grants.get(grantKey(slot.grantId).pk)
    const sameClient = slots
      .filter((slot) => grantOf(slot)?.clientId === pending.clientId)
      .sort((a, b) => a.n - b.n)[0]
    if (sameClient) return { n: sameClient.n, seen: sameClient, oldGrant: grantOf(sameClient) }
    for (let n = 0; n < limit; n++) {
      const slot = slots.find((s) => s.n === n)
      if (!slot) return { n }
      const grant = grantOf(slot)
      if (!grant || grant.expiresAt <= now || grantFenced(grant.createdAt, member)) {
        return { n, seen: slot, oldGrant: grant }
      }
    }
    return undefined
  }

  function reclaim(choice: Choice) {
    if (!choice.seen) return []
    const key = grantKey(choice.seen.grantId)
    if (!choice.oldGrant) {
      return [
        {
          ConditionCheck: {
            TableName: tableName,
            Key: key,
            ConditionExpression: 'attribute_not_exists(pk)',
          },
        },
      ]
    }
    return [
      {
        Delete: {
          TableName: tableName,
          Key: key,
          ConditionExpression: '#rg = :seenGen AND #exp = :seenExp',
          ExpressionAttributeNames: { '#rg': 'refreshGen', '#exp': 'expiresAt' },
          ExpressionAttributeValues: {
            ':seenGen': choice.oldGrant.refreshGen,
            ':seenExp': choice.oldGrant.expiresAt,
          },
        },
      },
    ]
  }

  function transaction(id: string, sub: string, read: ReadPhase, choice: Choice, code: string) {
    const { pending, member } = read
    const now = deps.now()
    const createdAt = new Date(now).toISOString()
    const grantId = randomBytes(16).toString('base64url')
    const grantExpiresAt = now + UNEXCHANGED_GRANT_MS
    const codeExpiresAt = now + CODE_TTL_MS
    const slotCondition = choice.seen
      ? {
          ConditionExpression: '#g = :seenGrant',
          ExpressionAttributeNames: { '#g': 'grantId' },
          ExpressionAttributeValues: { ':seenGrant': choice.seen.grantId },
        }
      : { ConditionExpression: 'attribute_not_exists(pk)' }
    const blockCheck = (key: ItemKey) => ({
      ConditionCheck: {
        TableName: tableName,
        Key: key,
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    })
    return new TransactWriteCommand({
      TransactItems: [
        {
          Delete: {
            TableName: mcpTableName,
            Key: pendingRequestKey(id),
            ConditionExpression: 'attribute_exists(pk)',
          },
        },
        memberUnchangedCheck(tableName, member),
        blockCheck(blockBySubKey(sub)),
        blockCheck(blockByEmailKey(member.emailNorm)),
        {
          Put: {
            TableName: tableName,
            Item: { ...grantSlotKey(sub, choice.n), grantId },
            ...slotCondition,
          },
        },
        {
          Put: {
            TableName: tableName,
            Item: {
              ...grantKey(grantId),
              ...grantIndexKey(sub, createdAt, grantId),
              grantId,
              googleSub: sub,
              clientId: pending.clientId,
              clientName: pending.clientName,
              clientDomain: pending.clientDomain,
              slot: choice.n,
              createdAt,
              refreshGen: 0,
              expiresAt: grantExpiresAt,
              ttl: ttlOf(grantExpiresAt),
            },
            ConditionExpression: 'attribute_not_exists(pk)',
          },
        },
        {
          Put: {
            TableName: tableName,
            Item: {
              ...authCodeKey(hashSecret(code)),
              grantId,
              googleSub: sub,
              clientId: pending.clientId,
              redirectUri: pending.redirectUri,
              codeChallenge: pending.codeChallenge,
              resource: pending.resource,
              expiresAt: codeExpiresAt,
              ttl: ttlOf(codeExpiresAt),
            },
          },
        },
        ...reclaim(choice),
        ...lowerSlotChecks(sub, read.slots, choice.n),
      ],
    })
  }

  function lowerSlotChecks(sub: string, slots: Slot[], below: number) {
    return Array.from({ length: below }, (_, n) => {
      const seen = slots.find((slot) => slot.n === n)
      const condition = seen
        ? {
            ConditionExpression: '#g = :seenGrant',
            ExpressionAttributeNames: { '#g': 'grantId' },
            ExpressionAttributeValues: { ':seenGrant': seen.grantId },
          }
        : { ConditionExpression: 'attribute_not_exists(pk)' }
      return { ConditionCheck: { TableName: tableName, Key: grantSlotKey(sub, n), ...condition } }
    })
  }

  // 'retry' with whether index 1 (the member check) failed; a Result ends the approval.
  function cancelled(error: unknown): Result | { retryAtMember: boolean } {
    if (!(error instanceof TransactionCanceledException)) throw error
    const codes = (error.CancellationReasons ?? []).map((reason) => reason.Code)
    if (codes.some((code) => code !== undefined && THROTTLED_CODES.has(code))) return busy()
    const failed = codes.flatMap((code, index) =>
      code === 'ConditionalCheckFailed' ? [index] : [],
    )
    if (failed.includes(0)) return notFound()
    if (failed.includes(2) || failed.includes(3)) return notApproved()
    const retry = (index: number) => index === 1 || index === 4 || index >= RECLAIM_INDEX
    if (failed.some(retry) || codes.includes('TransactionConflict')) {
      return { retryAtMember: failed.includes(1) }
    }
    throw error
  }

  async function approve(id: string, sub: string): Promise<Result> {
    let lastAtMember = false
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const read = await readPhase(id, sub)
      const choice = choose(read)
      if (!choice) return connectionLimit()
      const code = randomBytes(32).toString('base64url')
      try {
        await send(transaction(id, sub, read, choice, code))
      } catch (error) {
        const outcome = cancelled(error)
        if ('retryAtMember' in outcome) {
          lastAtMember = outcome.retryAtMember
          continue
        }
        return outcome
      }
      const { redirectUri, state } = read.pending
      return json(200, { redirectTo: withParams(redirectUri, { code, state, iss: issuer }) })
    }
    if (lastAtMember) return notApproved()
    return busy()
  }

  async function deny(id: string): Promise<Result> {
    const { redirectUri, state } = await readPending(id)
    try {
      await send(
        new DeleteCommand({
          TableName: mcpTableName,
          Key: pendingRequestKey(id),
          ConditionExpression: 'attribute_exists(pk)',
        }),
      )
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return notFound()
      throw error
    }
    const redirectTo = withParams(redirectUri, { error: 'access_denied', state, iss: issuer })
    return json(200, { redirectTo })
  }

  async function show(id: string, req: ApiRequest): Promise<Result> {
    const pending = await readPending(id)
    return json(200, {
      clientName: pending.clientName,
      clientDomain: pending.clientDomain,
      redirectHost: new URL(pending.redirectUri).host,
      domain: settings.domain,
      email: req.claims.email,
      connectionsPerMember: limit,
    })
  }

  async function route(id: string, req: ApiRequest): Promise<Result> {
    if (req.method === 'GET') return show(id, req)
    const parsed = approveBody.safeParse(req.body)
    if (!parsed.success) return errorResult(400, 'invalid_request')
    if (!req.actor.member) return notApproved()
    return parsed.data.approve ? approve(id, req.actor.googleSub) : deny(id)
  }

  async function listApps(sub: string, member: MemberItem | undefined): Promise<Result> {
    if (!member) return json(200, { items: [] })
    const items: GrantView[] = await grants.listForMember(sub, deps.now(), member)
    return json(200, { items })
  }

  async function appsRoute(req: ApiRequest): Promise<Result> {
    const match = APPS_PATH.exec(req.path)
    if (!match) return errorResult(404, 'not_found')
    const adminSub = match[1]
    const sub = adminSub ?? req.actor.googleSub
    const grantId = match[2]
    if (grantId === undefined) {
      if (req.method !== 'GET') return errorResult(405, 'method_not_allowed')
      return listApps(sub, adminSub === undefined ? req.actor.member : await members.get(sub))
    }
    if (!GRANT_ID.test(grantId)) return errorResult(404, 'not_found')
    if (req.method !== 'DELETE') return errorResult(405, 'method_not_allowed')
    return (await grants.revoke(grantId, sub)) ? json(200, {}) : errorResult(404, 'not_found')
  }

  return async (req) => {
    if (req.path === '/api/account/apps' || req.path.startsWith('/api/account/apps/')) {
      return appsRoute(req)
    }
    if (ADMIN_APPS_PATH.test(req.path)) return appsRoute(req)
    if (req.path !== '/api/connect' && !req.path.startsWith('/api/connect/')) return undefined
    const match = CONNECT_PATH.exec(req.path)
    const id = match?.[1] ?? ''
    if (!REQUEST_ID_PATTERN.test(id)) return notFound()
    if (req.method !== 'GET' && req.method !== 'POST') {
      return errorResult(405, 'method_not_allowed')
    }
    try {
      return await route(id, req)
    } catch (error) {
      if (error instanceof Outcome) return error.result
      if (error instanceof Error && THROTTLED_ERRORS.has(error.name)) return busy()
      throw error
    }
  }
}
