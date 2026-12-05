import {
  AdminDeleteUserCommand,
  ListUsersCommand,
  UserNotFoundException,
  type UserType,
} from '@aws-sdk/client-cognito-identity-provider'
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb'
import type { Limits } from '../../config/schema.js'
import { addressDigest, type LoadAddressKey } from '../../src/shared/address-key.js'
import { normaliseEmail } from '../../src/shared/email.js'
import { errorName } from '../../src/shared/error-name.js'
import {
  addrKey,
  BLOCKLIST_PK,
  jobStateKey,
  requestKey,
  type ItemKey,
} from '../../src/shared/table-keys.js'
import { DAY_MS } from '../../src/shared/time.js'
import type { DocSend } from '../app/dynamo.js'
import type { GrantStore } from '../app/grant-store.js'
import { googleSubOf } from '../app/id-token.js'
import type { InviteStore } from '../app/invite-store.js'
import type { MemberStore } from '../app/member-store.js'

export const STOP_MARGIN_MS = 60_000

export type CognitoCommand = ListUsersCommand | AdminDeleteUserCommand
interface CognitoOutput {
  Users?: UserType[]
  PaginationToken?: string
}
export type CognitoSend = (command: CognitoCommand) => Promise<CognitoOutput>

export interface Purger {
  link(code: string, now: number, seenDeletedAt?: string): Promise<void>
  account(googleSub: string, usernames: string[], now: number, seenDeletedAt: string): Promise<void>
}

export interface CleanupDeps {
  tableName: string
  userPoolId: string
  adminGoogleSub: string
  limits: Pick<
    Limits,
    'strangerCleanupDays' | 'deletedLinkRecoveryDays' | 'deletedAccountRecoveryDays'
  >
  cognitoSend: CognitoSend
  send: DocSend
  loadAddressKey: LoadAddressKey
  invites: Pick<InviteStore, 'expire'>
  members: Pick<MemberStore, 'get'>
  sweep: (entryId: string) => Promise<unknown>
  purger?: Purger
  revokeEveryGrant?: GrantStore['revoke']
}

export interface CleanupResult {
  strangersDeleted: number
  processed: number
  finished: boolean
}

interface PoolUser {
  username: string
  createdAt: number
  email?: string
}

type Users = Map<string, PoolUser[]>
type Item = Record<string, unknown>
type StartKey = Record<string, unknown> | undefined

const GRANT_PREFIX = 'MCPGRANT#'

const TABLE_FILTER = {
  FilterExpression:
    'begins_with(pk, :inv) OR begins_with(pk, :req)' +
    ' OR (begins_with(pk, :link) AND (attribute_exists(deletedAt) OR attribute_exists(purging)))' +
    ' OR (sk = :profile AND #s = :deleted)' +
    ' OR (pk = :bl AND #st = :active AND attribute_not_exists(sweptAt))',
  ExpressionAttributeNames: { '#s': 'status', '#st': 'state' },
  ExpressionAttributeValues: {
    ':inv': 'INVITE#',
    ':req': 'REQUEST#',
    ':link': 'LINK#',
    ':profile': 'PROFILE',
    ':deleted': 'deleted',
    ':bl': BLOCKLIST_PK,
    ':active': 'active',
  },
}

function attribute(user: UserType, name: string): string | undefined {
  return user.Attributes?.find((a) => a.Name === name)?.Value
}

function subOfUser(user: UserType): string | null {
  const raw = attribute(user, 'identities')
  if (raw === undefined) return null
  try {
    return googleSubOf(JSON.parse(raw))
  } catch {
    return null
  }
}

async function listUsers(deps: CleanupDeps): Promise<Users> {
  const users: Users = new Map()
  let skipped = 0
  let token: string | undefined
  do {
    const out = await deps.cognitoSend(
      new ListUsersCommand({ UserPoolId: deps.userPoolId, Limit: 60, PaginationToken: token }),
    )
    for (const user of out.Users ?? []) {
      const sub = subOfUser(user)
      if (!sub || !user.Username || !user.UserCreateDate) {
        skipped += 1
        continue
      }
      const email = attribute(user, 'email')
      const entry: PoolUser = {
        username: user.Username,
        createdAt: user.UserCreateDate.getTime(),
        ...(email ? { email } : {}),
      }
      users.set(sub, [...(users.get(sub) ?? []), entry])
    }
    token = out.PaginationToken
  } while (token)
  if (skipped > 0) console.warn('Cleanup skipped users without a Google identity', { skipped })
  return users
}

async function deleteUsers(deps: CleanupDeps, usernames: string[]): Promise<void> {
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

async function getItem(deps: CleanupDeps, key: ItemKey): Promise<Item | undefined> {
  const out = await deps.send(
    new GetCommand({ TableName: deps.tableName, Key: key, ConsistentRead: true }),
  )
  return out.Item
}

async function hasLiveInvite(deps: CleanupDeps, users: PoolUser[], now: number): Promise<boolean> {
  for (const { email } of users) {
    if (!email) continue
    const digest = addressDigest(await deps.loadAddressKey(), normaliseEmail(email))
    const addr = await getItem(deps, addrKey(digest))
    if (
      typeof addr?.liveInvite === 'string' &&
      typeof addr.liveInviteUntil === 'number' &&
      addr.liveInviteUntil > now
    ) {
      return true
    }
  }
  return false
}

async function isStranger(
  deps: CleanupDeps,
  sub: string,
  users: PoolUser[],
  now: number,
): Promise<boolean> {
  if (await deps.members.get(sub)) return false
  const request = await getItem(deps, requestKey(sub))
  if (request && typeof request.expiresAt === 'number' && request.expiresAt > now) return false
  return !(await hasLiveInvite(deps, users, now))
}

async function deleteStrangers(
  deps: CleanupDeps,
  users: Users,
  now: number,
  timeLeft: () => number,
): Promise<{ deleted: number; finished: boolean }> {
  const cutoff = now - deps.limits.strangerCleanupDays * DAY_MS
  let deleted = 0
  for (const [sub, list] of [...users]) {
    if (sub === deps.adminGoogleSub || list.some((u) => u.createdAt >= cutoff)) continue
    if (timeLeft() < STOP_MARGIN_MS) return { deleted, finished: false }
    try {
      if (!(await isStranger(deps, sub, list, now))) continue
      await deleteUsers(
        deps,
        list.map((u) => u.username),
      )
      users.delete(sub)
      deleted += 1
    } catch (error) {
      console.error('Cleanup item failed', { kind: 'MEMBER', error: errorName(error) })
    }
  }
  return { deleted, finished: true }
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

function olderThan(value: unknown, days: number, now: number): boolean {
  return typeof value === 'string' && Date.parse(value) <= now - days * DAY_MS
}

async function expireRequest(deps: CleanupDeps, item: Item, users: Users, now: number) {
  const sub = String(item.googleSub)
  const failed = await conflicts(
    deps.send(
      new DeleteCommand({
        TableName: deps.tableName,
        Key: requestKey(sub),
        ConditionExpression: '#st = :state AND expiresAt <= :now',
        ExpressionAttributeNames: { '#st': 'state' },
        ExpressionAttributeValues: { ':state': item.state, ':now': now },
      }),
    ),
  )
  if (failed || item.state !== 'pending' || sub === deps.adminGoogleSub) return
  if (await deps.members.get(sub)) return
  await deleteUsers(
    deps,
    (users.get(sub) ?? []).map((u) => u.username),
  )
  users.delete(sub)
}

// The partition prefix only (MEMBER, REQUEST, INVITE, LINK, BLOCKLIST, MCPGRANT): keys can carry Google IDs.
function itemKind(item: Item): string {
  return String(item.pk).split('#')[0] ?? ''
}

function tableFilter(deps: CleanupDeps) {
  if (!deps.revokeEveryGrant) return TABLE_FILTER
  return {
    ...TABLE_FILTER,
    FilterExpression: `${TABLE_FILTER.FilterExpression} OR begins_with(pk, :grant)`,
    ExpressionAttributeValues: {
      ...TABLE_FILTER.ExpressionAttributeValues,
      ':grant': GRANT_PREFIX,
    },
  }
}

async function handleItem(deps: CleanupDeps, item: Item, users: Users, now: number) {
  const pk = String(item.pk)
  const { limits } = deps
  if (pk.startsWith(GRANT_PREFIX)) {
    await deps.revokeEveryGrant?.(String(item.grantId), String(item.googleSub))
  } else if (pk.startsWith('INVITE#')) {
    if (item.state === 'open' && typeof item.expiresAt === 'number' && item.expiresAt <= now) {
      await deps.invites.expire(String(item.inviteId), now)
    }
  } else if (pk.startsWith('REQUEST#')) {
    if (typeof item.expiresAt === 'number' && item.expiresAt <= now) {
      await expireRequest(deps, item, users, now)
    }
  } else if (pk.startsWith('LINK#')) {
    if (
      item.purging !== undefined ||
      olderThan(item.deletedAt, limits.deletedLinkRecoveryDays, now)
    ) {
      const seen = typeof item.deletedAt === 'string' ? item.deletedAt : undefined
      await deps.purger?.link(String(item.code), now, seen)
    }
  } else if (item.sk === 'PROFILE' && item.status === 'deleted') {
    const sub = String(item.googleSub)
    if (
      sub !== deps.adminGoogleSub &&
      olderThan(item.deletedAt, limits.deletedAccountRecoveryDays, now)
    ) {
      const usernames = (users.get(sub) ?? []).map((u) => u.username)
      await deps.purger?.account(sub, usernames, now, String(item.deletedAt))
    }
  } else if (pk === BLOCKLIST_PK && item.state === 'active' && item.sweptAt === undefined) {
    await deps.sweep(String(item.entryId))
  }
}

interface JobState {
  cursor?: Record<string, unknown>
  startedOn: string
  processed: number
}

async function readState(deps: CleanupDeps, now: number): Promise<JobState> {
  const item = await getItem(deps, jobStateKey('cleanup'))
  const cursor = item?.cursor as Record<string, unknown> | undefined
  if (item && cursor) {
    return { cursor, startedOn: String(item.startedOn), processed: Number(item.processed ?? 0) }
  }
  return { startedOn: new Date(now).toISOString().slice(0, 10), processed: 0 }
}

async function tablePass(
  deps: CleanupDeps,
  users: Users,
  now: number,
  timeLeft: () => number,
): Promise<{ processed: number; finished: boolean }> {
  const state = await readState(deps, now)
  let { processed } = state
  let startKey: StartKey = state.cursor
  do {
    if (timeLeft() < STOP_MARGIN_MS) return { processed, finished: false }
    const page = await deps.send(
      new ScanCommand({
        TableName: deps.tableName,
        ...tableFilter(deps),
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
    )
    for (const item of page.Items ?? []) {
      try {
        await handleItem(deps, item, users, now)
      } catch (error) {
        console.error('Cleanup item failed', { kind: itemKind(item), error: errorName(error) })
      }
    }
    processed += page.Items?.length ?? 0
    startKey = page.LastEvaluatedKey
    await deps.send(
      new PutCommand({
        TableName: deps.tableName,
        Item: {
          ...jobStateKey('cleanup'),
          ...(startKey ? { cursor: startKey } : {}),
          startedOn: state.startedOn,
          processed,
        },
      }),
    )
  } while (startKey)
  return { processed, finished: true }
}

export async function runCleanup(
  deps: CleanupDeps,
  now: number,
  timeLeft: () => number,
): Promise<CleanupResult> {
  const users = await listUsers(deps)
  const strangers = await deleteStrangers(deps, users, now, timeLeft)
  if (!strangers.finished) {
    return { strangersDeleted: strangers.deleted, processed: 0, finished: false }
  }
  const pass = await tablePass(deps, users, now, timeLeft)
  return { strangersDeleted: strangers.deleted, ...pass }
}
