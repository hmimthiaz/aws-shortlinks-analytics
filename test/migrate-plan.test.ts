import type { UpdateCommandInput } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it } from 'vitest'
import { MigrationRefused, planLinkUpdate, planMigration } from '../scripts/migrate/plan.js'

const ADMIN = '111111111111111111111'
const TABLE = 'data'
const NOW = '2026-12-03T10:00:00.000Z'
const EMAIL = 'Sample.Admin+x@GoogleMail.com'

const legacyActive = {
  pk: 'LINK#abc',
  sk: 'LINK',
  code: 'abc',
  status: 'active',
  ownerId: 'seed-script',
  createdAt: '2026-11-01T00:00:00.000Z',
}

const legacyDisabled = {
  pk: 'LINK#def',
  sk: 'LINK',
  code: 'def',
  status: 'disabled',
  ownerId: 'cognito-sub-1',
  disabledReason: 'admin',
  createdAt: '2026-11-02T00:00:00.000Z',
  updatedAt: '2026-11-05T00:00:00.000Z',
}

const tombstone = {
  pk: 'LINK#old',
  sk: 'LINK',
  code: 'old',
  status: 'removed',
  createdAt: '2026-10-01T00:00:00.000Z',
}

function without(item: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).filter(([name]) => name !== key))
}

function plan(items: Record<string, unknown>[]) {
  return planMigration(TABLE, { items, adminGoogleSub: ADMIN, adminEmail: EMAIL, now: NOW })
}

function applyUpdate(
  item: Record<string, unknown>,
  update: UpdateCommandInput,
): Record<string, unknown> {
  const next = { ...item }
  const names = update.ExpressionAttributeNames ?? {}
  const values = update.ExpressionAttributeValues ?? {}
  const [setPart = '', removePart] = (update.UpdateExpression ?? '').split(' REMOVE ')
  for (const assignment of setPart.replace(/^SET /, '').split(', ')) {
    const [name = '', value = ''] = assignment.split(' = ')
    next[names[name] ?? name] = values[value]
  }
  for (const name of removePart?.split(', ') ?? []) delete next[name]
  return next
}

describe('planLinkUpdate', () => {
  it('re-owns a legacy active link', () => {
    const update = planLinkUpdate(TABLE, legacyActive, ADMIN)
    expect(update).toEqual({
      TableName: TABLE,
      Key: { pk: 'LINK#abc', sk: 'LINK' },
      UpdateExpression: 'SET ownerId = :owner, #s = :status, gsi1pk = :gsi1pk, gsi1sk = :gsi1sk',
      ConditionExpression:
        '#s = :oldStatus AND ownerId = :oldOwner AND attribute_not_exists(updatedAt)',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: {
        ':owner': ADMIN,
        ':status': 'active',
        ':gsi1pk': 'OWNER#' + ADMIN,
        ':gsi1sk': '2026-11-01T00:00:00.000Z#abc',
        ':oldStatus': 'active',
        ':oldOwner': 'seed-script',
      },
    })
  })

  it('turns a legacy disabled link into an owner disable', () => {
    const update = planLinkUpdate(TABLE, legacyDisabled, ADMIN)
    expect(update?.UpdateExpression).toBe(
      'SET ownerId = :owner, #s = :status, gsi1pk = :gsi1pk, gsi1sk = :gsi1sk, ownerDisabled = :true REMOVE disabledReason',
    )
    expect(update?.ExpressionAttributeValues?.[':status']).toBe('disabled')
    expect(update?.ExpressionAttributeValues?.[':true']).toBe(true)
    expect(update?.ExpressionAttributeValues?.[':oldUpdatedAt']).toBe('2026-11-05T00:00:00.000Z')
    expect(update?.ConditionExpression?.endsWith('AND updatedAt = :oldUpdatedAt')).toBe(true)
  })

  it('moves a phase 2 admin disable of a re-owned link to an owner disable', () => {
    const item = {
      pk: 'LINK#ghi',
      sk: 'LINK',
      code: 'ghi',
      status: 'disabled',
      ownerId: 'seed-script',
      adminDisabled: true,
      createdAt: '2026-11-03T00:00:00.000Z',
    }
    const update = planLinkUpdate(TABLE, item, ADMIN)
    expect(update?.UpdateExpression).toContain('ownerDisabled = :true')
    expect(update?.UpdateExpression).toMatch(/ REMOVE adminDisabled$/)
    expect(update?.ExpressionAttributeValues?.[':status']).toBe('disabled')

    const adminOwned = {
      ...item,
      ownerId: ADMIN,
      gsi1pk: 'OWNER#' + ADMIN,
      gsi1sk: '2026-11-03T00:00:00.000Z#ghi',
    }
    expect(planLinkUpdate(TABLE, adminOwned, ADMIN)).toBeUndefined()
  })

  it('conditions on a missing owner', () => {
    const item = without(legacyActive, 'ownerId')
    const update = planLinkUpdate(TABLE, item, ADMIN)
    expect(update?.ConditionExpression).toContain('attribute_not_exists(ownerId)')
    expect(update?.ExpressionAttributeValues).not.toHaveProperty(':oldOwner')
  })

  it('plans nothing for a migrated link and fixes a stale status', () => {
    const migrated = {
      pk: 'LINK#jkl',
      sk: 'LINK',
      code: 'jkl',
      status: 'disabled',
      ownerId: ADMIN,
      ownerDisabled: true,
      createdAt: '2026-11-04T00:00:00.000Z',
      gsi1pk: 'OWNER#' + ADMIN,
      gsi1sk: '2026-11-04T00:00:00.000Z#jkl',
    }
    expect(planLinkUpdate(TABLE, migrated, ADMIN)).toBeUndefined()

    const stale = planLinkUpdate(TABLE, { ...migrated, status: 'active' }, ADMIN)
    expect(stale?.ExpressionAttributeValues?.[':status']).toBe('disabled')
    expect(stale?.UpdateExpression).not.toContain('ownerDisabled')
  })
})

describe('planMigration', () => {
  it('plans updates, tombstones and the admin member', () => {
    const result = plan([tombstone, legacyActive, legacyDisabled])
    expect(result.links).toBe(3)
    expect(result.tombstoneCodes).toEqual(['old'])
    expect(result.updates).toHaveLength(2)
    expect(result.member).toEqual({
      TableName: TABLE,
      Item: {
        pk: 'MEMBER#' + ADMIN,
        sk: 'PROFILE',
        googleSub: ADMIN,
        email: EMAIL,
        emailNorm: 'sampleadmin@gmail.com',
        status: 'active',
        joinedAt: '2026-10-01T00:00:00.000Z',
        via: 'migration',
        gsi1pk: 'MEMBERS#active',
        gsi1sk: '2026-10-01T00:00:00.000Z#' + ADMIN,
      },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
  })

  it('is idempotent once its updates are applied', () => {
    const phase2 = {
      pk: 'LINK#ghi',
      sk: 'LINK',
      code: 'ghi',
      status: 'disabled',
      ownerId: 'seed-script',
      adminDisabled: true,
      createdAt: '2026-11-03T00:00:00.000Z',
    }
    const ownerless = without({ ...legacyActive, pk: 'LINK#mno', code: 'mno' }, 'ownerId')
    const items: Record<string, unknown>[] = [
      tombstone,
      legacyActive,
      legacyDisabled,
      phase2,
      ownerless,
    ]
    const first = plan(items)
    expect(first.updates).toHaveLength(4)

    const applied = items.map((item) => {
      const update = first.updates.find((u) => (u.Key as { pk: string }).pk === item.pk)
      return update === undefined ? item : applyUpdate(item, update)
    })
    const withoutMember = plan(applied)
    expect(withoutMember.updates).toEqual([])
    expect(withoutMember.member).toBeDefined()

    const withMember = plan([...applied, first.member?.Item ?? {}])
    expect(withMember.updates).toEqual([])
    expect(withMember.member).toBeUndefined()
  })

  it('skips the member when the admin already exists', () => {
    expect(plan([legacyActive, { pk: 'MEMBER#' + ADMIN, sk: 'PROFILE' }]).member).toBeUndefined()
  })

  it('uses now for an empty table', () => {
    const result = plan([])
    expect(result.links).toBe(0)
    expect(result.member?.Item?.joinedAt).toBe(NOW)
  })

  it('refuses another member', () => {
    const run = () => plan([legacyActive, { pk: 'MEMBER#222', sk: 'PROFILE' }])
    expect(run).toThrow(MigrationRefused)
    expect(run).toThrow('Found member MEMBER#222 besides the admin')
  })

  it('refuses a link without createdAt', () => {
    const item = without(legacyActive, 'createdAt')
    const run = () => plan([item])
    expect(run).toThrow(MigrationRefused)
    expect(run).toThrow('Link LINK#abc has no code or createdAt; fix it by hand, then run again.')
  })

  it('refuses an unknown status', () => {
    const run = () => plan([{ ...legacyActive, status: 'paused' }])
    expect(run).toThrow(MigrationRefused)
    expect(run).toThrow('Link abc has status paused; fix it by hand, then run again.')
  })

  it('ignores items that are neither links nor members', () => {
    const result = plan([{ pk: 'COUNT#2026-12-01', sk: 'CHECKS' }, legacyActive])
    expect(result.links).toBe(1)
    expect(result.updates).toHaveLength(1)
  })
})
