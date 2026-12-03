import type { PutCommandInput, UpdateCommandInput } from '@aws-sdk/lib-dynamodb'
import { normaliseEmail } from '../../src/shared/email.js'
import { deriveStatus, FLAG_NAMES } from '../../src/shared/link-state.js'
import { linkIndexKey, linkKey, memberIndexKey, memberKey } from '../../src/shared/table-keys.js'

export class MigrationRefused extends Error {}

export interface MigrationInput {
  items: Record<string, unknown>[]
  adminGoogleSub: string
  adminEmail: string
  now: string
}

export interface MigrationPlan {
  links: number
  updates: UpdateCommandInput[]
  member?: PutCommandInput
  tombstoneCodes: string[]
}

type LinkStatus = 'active' | 'disabled' | 'removed'

interface CheckedLink {
  code: string
  createdAt: string
  status: LinkStatus
}

function isLinkItem(item: Record<string, unknown>): boolean {
  return item.sk === 'LINK' && typeof item.pk === 'string' && item.pk.startsWith('LINK#')
}

function isMemberItem(item: Record<string, unknown>): boolean {
  return item.sk === 'PROFILE' && typeof item.pk === 'string' && item.pk.startsWith('MEMBER#')
}

function checkLink(item: Record<string, unknown>): CheckedLink {
  const { code, createdAt, status } = item
  if (typeof code !== 'string' || typeof createdAt !== 'string') {
    throw new MigrationRefused(
      `Link ${String(item.pk)} has no code or createdAt; fix it by hand, then run again.`,
    )
  }
  if (status !== 'active' && status !== 'disabled' && status !== 'removed') {
    throw new MigrationRefused(
      `Link ${code} has status ${String(status)}; fix it by hand, then run again.`,
    )
  }
  return { code, createdAt, status }
}

export function planLinkUpdate(
  tableName: string,
  item: Record<string, unknown>,
  adminGoogleSub: string,
): UpdateCommandInput | undefined {
  const { code, createdAt, status } = checkLink(item)
  if (status === 'removed') return undefined

  const legacy = FLAG_NAMES.every((name) => item[name] === undefined)
  const reowned = item.ownerId !== adminGoogleSub
  const ownerDisabled =
    item.ownerDisabled === true ||
    (legacy && status === 'disabled') ||
    (reowned && item.adminDisabled === true)
  const ownerDisabledNew = ownerDisabled && item.ownerDisabled !== true

  const flags: Record<string, unknown> = {}
  for (const name of FLAG_NAMES) {
    if (item[name] !== undefined) flags[name] = item[name]
  }
  if (ownerDisabled) flags.ownerDisabled = true
  if (reowned) delete flags.adminDisabled
  const newStatus = deriveStatus(flags)
  const idx = linkIndexKey(adminGoogleSub, createdAt, code)
  const hasReason = item.disabledReason !== undefined

  const needed =
    reowned ||
    ownerDisabledNew ||
    hasReason ||
    status !== newStatus ||
    item.gsi1pk !== idx.gsi1pk ||
    item.gsi1sk !== idx.gsi1sk
  if (!needed) return undefined

  const values: Record<string, unknown> = {
    ':owner': adminGoogleSub,
    ':status': newStatus,
    ':gsi1pk': idx.gsi1pk,
    ':gsi1sk': idx.gsi1sk,
    ':oldStatus': status,
  }
  let update = 'SET ownerId = :owner, #s = :status, gsi1pk = :gsi1pk, gsi1sk = :gsi1sk'
  if (ownerDisabledNew) {
    update += ', ownerDisabled = :true'
    values[':true'] = true
  }
  const removed: string[] = []
  if (hasReason) removed.push('disabledReason')
  if (reowned && item.adminDisabled !== undefined) removed.push('adminDisabled')
  if (removed.length > 0) update += ` REMOVE ${removed.join(', ')}`

  let ownerCondition = 'attribute_not_exists(ownerId)'
  if (item.ownerId !== undefined) {
    ownerCondition = 'ownerId = :oldOwner'
    values[':oldOwner'] = item.ownerId
  }
  let updatedCondition = 'attribute_not_exists(updatedAt)'
  if (item.updatedAt !== undefined) {
    updatedCondition = 'updatedAt = :oldUpdatedAt'
    values[':oldUpdatedAt'] = item.updatedAt
  }

  return {
    TableName: tableName,
    Key: linkKey(code),
    UpdateExpression: update,
    ConditionExpression: `#s = :oldStatus AND ${ownerCondition} AND ${updatedCondition}`,
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: values,
  }
}

export function planMigration(tableName: string, input: MigrationInput): MigrationPlan {
  const { items, adminGoogleSub, adminEmail, now } = input
  const adminPk = memberKey(adminGoogleSub).pk
  const updates: UpdateCommandInput[] = []
  const tombstoneCodes: string[] = []
  let links = 0
  let adminFound = false
  let joinedAt: string | undefined

  for (const item of items) {
    if (isMemberItem(item)) {
      if (item.pk !== adminPk) {
        throw new MigrationRefused(
          `Found member ${String(item.pk)} besides the admin; this migration runs only before anyone else joins.`,
        )
      }
      adminFound = true
      continue
    }
    if (!isLinkItem(item)) continue
    links += 1
    const { code, createdAt, status } = checkLink(item)
    if (joinedAt === undefined || createdAt < joinedAt) joinedAt = createdAt
    if (status === 'removed') {
      tombstoneCodes.push(code)
      continue
    }
    const update = planLinkUpdate(tableName, item, adminGoogleSub)
    if (update !== undefined) updates.push(update)
  }

  const plan: MigrationPlan = { links, updates, tombstoneCodes }
  if (!adminFound) {
    const joined = joinedAt ?? now
    plan.member = {
      TableName: tableName,
      Item: {
        ...memberKey(adminGoogleSub),
        googleSub: adminGoogleSub,
        email: adminEmail,
        emailNorm: normaliseEmail(adminEmail),
        status: 'active',
        joinedAt: joined,
        via: 'migration',
        ...memberIndexKey('active', joined, adminGoogleSub),
      },
      ConditionExpression: 'attribute_not_exists(pk)',
    }
  }
  return plan
}
