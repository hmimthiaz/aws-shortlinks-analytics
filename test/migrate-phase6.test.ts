import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import {
  DeleteCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import {
  type MigrateCommand,
  type MigrateOutput,
  type MigrateSend,
  parseMigrateArgs,
  runMigration,
} from '../scripts/migrate-phase6.js'
import { MigrationRefused } from '../scripts/migrate/plan.js'

const ADMIN = '111111111111111111111'
const DATA = 'shortlinks-test-data'
const STATS = 'shortlinks-test-stats'
const NOW = '2026-12-03T10:00:00.000Z'
const FIRST_PAGE_END = { pk: 'LINK#abc', sk: 'LINK' }

const legacyAbc = {
  pk: 'LINK#abc',
  sk: 'LINK',
  code: 'abc',
  status: 'active',
  ownerId: 'seed-script',
  createdAt: '2026-11-01T00:00:00.000Z',
}

const migratedAbc = {
  ...legacyAbc,
  ownerId: ADMIN,
  gsi1pk: 'OWNER#' + ADMIN,
  gsi1sk: '2026-11-01T00:00:00.000Z#abc',
}

const migratedDef = {
  pk: 'LINK#def',
  sk: 'LINK',
  code: 'def',
  status: 'active',
  ownerId: ADMIN,
  createdAt: '2026-11-02T00:00:00.000Z',
  gsi1pk: 'OWNER#' + ADMIN,
  gsi1sk: '2026-11-02T00:00:00.000Z#def',
}

const tombstone = {
  pk: 'LINK#old',
  sk: 'LINK',
  code: 'old',
  status: 'removed',
  createdAt: '2026-10-01T00:00:00.000Z',
}

const adminMember = { pk: 'MEMBER#' + ADMIN, sk: 'PROFILE', googleSub: ADMIN }

const statsRows = [
  { pk: 'LINK#old', sk: 'DAY#2026-10-01' },
  { pk: 'LINK#old', sk: 'DAY#2026-10-02' },
]

interface FakeTable {
  pages: Record<string, unknown>[][]
  stats?: Record<string, unknown>[]
  onPut?: () => void
  onUpdate?: () => void
}

function fakeSend(table: FakeTable) {
  function route(command: MigrateCommand): MigrateOutput {
    if (command instanceof ScanCommand) {
      const index = command.input.ExclusiveStartKey ? 1 : 0
      const last = index === table.pages.length - 1
      return {
        Items: table.pages[index] ?? [],
        ...(last ? {} : { LastEvaluatedKey: FIRST_PAGE_END }),
      }
    }
    if (command instanceof QueryCommand) return { Items: table.stats ?? [] }
    if (command instanceof PutCommand) table.onPut?.()
    if (command instanceof UpdateCommand) table.onUpdate?.()
    return {}
  }
  return vi.fn<MigrateSend>((command) => Promise.resolve().then(() => route(command)))
}

function run(send: MigrateSend, apply: boolean) {
  const lines: string[] = []
  const result = runMigration({
    send,
    dataTable: DATA,
    statsTable: STATS,
    adminGoogleSub: ADMIN,
    adminEmail: 'admin@example.com',
    apply,
    now: NOW,
    log: (line) => lines.push(line),
  })
  return { result, lines }
}

function sent(send: ReturnType<typeof fakeSend>): MigrateCommand[] {
  return send.mock.calls.map(([command]) => command)
}

function writes(send: ReturnType<typeof fakeSend>): MigrateCommand[] {
  return sent(send).filter(
    (c) => c instanceof PutCommand || c instanceof UpdateCommand || c instanceof DeleteCommand,
  )
}

function conflict(): never {
  throw new ConditionalCheckFailedException({ message: 'failed', $metadata: {} })
}

const fresh = (): FakeTable => ({
  pages: [[legacyAbc, migratedDef], [tombstone]],
  stats: statsRows,
})

describe('parseMigrateArgs', () => {
  it('defaults to a dry run', () => {
    expect(parseMigrateArgs([])).toEqual({ apply: false })
  })

  it('applies with --apply', () => {
    expect(parseMigrateArgs(['--apply'])).toEqual({ apply: true })
  })

  it.each([[['--apply', 'x']], [['--force']]])('rejects %j', (args) => {
    expect(() => parseMigrateArgs(args)).toThrow('Usage: pnpm run migrate:phase6 [--apply]')
  })
})

describe('runMigration', () => {
  it('dry run reads every page and the tombstone stats, writes nothing', async () => {
    const send = fakeSend(fresh())
    const { result, lines } = run(send, false)
    await result

    const scans = sent(send).filter((c) => c instanceof ScanCommand)
    expect(scans).toHaveLength(2)
    expect(scans[0]?.input).toEqual({ TableName: DATA, ConsistentRead: true })
    expect(scans[1]?.input).toEqual({
      TableName: DATA,
      ConsistentRead: true,
      ExclusiveStartKey: FIRST_PAGE_END,
    })
    const queries = sent(send).filter((c) => c instanceof QueryCommand)
    expect(queries.map((c) => c.input)).toEqual([
      {
        TableName: STATS,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': 'LINK#old' },
        ProjectionExpression: 'pk, sk',
      },
    ])
    expect(writes(send)).toEqual([])
    expect(lines).toEqual([
      'Dry run: nothing written. Run pnpm run migrate:phase6 --apply to write.',
      'links 3  updates 1  member create  tombstones 1  stats rows 2',
    ])
  })

  it('apply writes member, then updates, then stats deletes', async () => {
    const send = fakeSend(fresh())
    const { result, lines } = run(send, true)
    const counts = await result

    const ordered = writes(send)
    expect(ordered.map((c) => c.constructor.name)).toEqual([
      'PutCommand',
      'UpdateCommand',
      'DeleteCommand',
      'DeleteCommand',
    ])
    expect((ordered[0] as PutCommand).input.Item).toMatchObject({
      pk: 'MEMBER#' + ADMIN,
      sk: 'PROFILE',
    })
    expect((ordered[0] as PutCommand).input.ConditionExpression).toBe('attribute_not_exists(pk)')
    expect((ordered[1] as UpdateCommand).input.Key).toEqual({ pk: 'LINK#abc', sk: 'LINK' })
    expect((ordered[2] as DeleteCommand).input).toEqual({
      TableName: STATS,
      Key: { pk: 'LINK#old', sk: 'DAY#2026-10-01' },
    })
    expect((ordered[3] as DeleteCommand).input).toEqual({
      TableName: STATS,
      Key: { pk: 'LINK#old', sk: 'DAY#2026-10-02' },
    })
    expect(counts).toEqual({
      links: 3,
      updates: 1,
      member: 'create',
      tombstones: 1,
      statsRows: 2,
      applied: 1,
      conflicts: 0,
      statsDeleted: 2,
    })
    expect(lines).toEqual([
      'links 3  updates 1  member create  tombstones 1  stats rows 2',
      'applied 1  conflicts 0  member created  stats rows deleted 2',
    ])
  })

  it('re-running on the migrated state writes nothing', async () => {
    const send = fakeSend({
      pages: [
        [migratedAbc, migratedDef],
        [tombstone, adminMember],
      ],
    })
    const { result, lines } = run(send, true)
    const counts = await result

    expect(writes(send)).toEqual([])
    expect(counts).toMatchObject({ updates: 0, member: 'exists', statsRows: 0, conflicts: 0 })
    expect(lines).toEqual([
      'links 3  updates 0  member exists  tombstones 1  stats rows 0',
      'applied 0  conflicts 0  member exists  stats rows deleted 0',
    ])
  })

  it('counts an update conflict, still deletes stats, asks to run again', async () => {
    const send = fakeSend({ ...fresh(), onUpdate: conflict })
    const { result, lines } = run(send, true)
    const counts = await result

    expect(counts).toMatchObject({ applied: 0, conflicts: 1, statsDeleted: 2 })
    expect(writes(send).filter((c) => c instanceof DeleteCommand)).toHaveLength(2)
    expect(lines).toContain('applied 0  conflicts 1  member created  stats rows deleted 2')
    expect(lines).toContain(
      'Some items changed while migrating; run pnpm run migrate:phase6 again.',
    )
  })

  it('counts a member put conflict', async () => {
    const send = fakeSend({ ...fresh(), onPut: conflict })
    const { result, lines } = run(send, true)
    const counts = await result

    expect(counts).toMatchObject({ applied: 1, conflicts: 1, statsDeleted: 2 })
    expect(lines).toContain('applied 1  conflicts 1  member exists  stats rows deleted 2')
    expect(lines).toContain(
      'Some items changed while migrating; run pnpm run migrate:phase6 again.',
    )
  })

  it.each([false, true])('refuses another member before any write (apply %s)', async (apply) => {
    const send = fakeSend({
      pages: [[legacyAbc], [{ pk: 'MEMBER#222', sk: 'PROFILE' }]],
      stats: statsRows,
    })
    const { result } = run(send, apply)

    await expect(result).rejects.toBeInstanceOf(MigrationRefused)
    expect(writes(send)).toEqual([])
  })

  it('stops on any other error without deleting stats', async () => {
    const send = fakeSend({
      ...fresh(),
      onUpdate: () => {
        throw new Error('boom')
      },
    })
    const { result } = run(send, true)

    await expect(result).rejects.toThrow('boom')
    expect(writes(send).filter((c) => c instanceof DeleteCommand)).toEqual([])
  })
})
