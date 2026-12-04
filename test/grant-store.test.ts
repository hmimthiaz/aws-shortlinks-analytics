import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import {
  ConnectionsNotClosedError,
  dynamoGrantStore,
  grantFenced,
  memberUnchangedCheck,
} from '../functions/app/grant-store.js'
import type { DocCommand, DocOutput, DocSend } from '../functions/app/dynamo.js'

const NOW = 1_000_000
const JOINED = '2026-01-01T00:00:00.000Z'
const member = { joinedAt: JOINED }

function condFail() {
  return new ConditionalCheckFailedException({ message: 'x', $metadata: {} })
}

function grant(over: Record<string, unknown> = {}) {
  return {
    grantId: 'g1',
    googleSub: '42',
    clientId: 'c',
    clientName: 'Claude',
    clientDomain: 'claude.ai',
    slot: 2,
    createdAt: '2026-06-01T00:00:00.000Z',
    refreshHash: 'secret',
    pastRefreshHashes: ['old'],
    refreshGen: 1,
    expiresAt: NOW + 10,
    ...over,
  }
}

interface Input {
  IndexName?: string
  ScanIndexForward?: boolean
  ConsistentRead?: boolean
  ConditionExpression?: string
  Key: { pk: string; sk: string }
  ExpressionAttributeValues: Record<string, string>
}

function input(command: DocCommand): Input {
  return (command as unknown as { input: Input }).input
}

describe('listForMember', () => {
  it('queries the index newest first and hides expired grants and secrets', async () => {
    const send = vi.fn<DocSend>(() =>
      Promise.resolve({
        Items: [grant(), grant({ grantId: 'old', expiresAt: NOW - 1 })],
      }),
    )
    const out = await dynamoGrantStore('t', send).listForMember('42', NOW, member)
    const sent = send.mock.calls[0]![0]
    expect(sent).toBeInstanceOf(QueryCommand)
    expect(input(sent).IndexName).toBe('gsi1')
    expect(input(sent).ExpressionAttributeValues[':pk']).toBe('MCPGRANTS#42')
    expect(input(sent).ScanIndexForward).toBe(false)
    expect(out).toHaveLength(1)
    expect(Object.keys(out[0]!).sort()).toEqual(
      ['clientDomain', 'clientName', 'createdAt', 'grantId'].sort(),
    )
  })

  it('includes lastUsedAt when set and follows pages', async () => {
    const send = vi
      .fn<DocSend>()
      .mockResolvedValueOnce({ Items: [grant()], LastEvaluatedKey: { k: 1 } })
      .mockResolvedValueOnce({ Items: [grant({ grantId: 'g2', lastUsedAt: 'L' })] })
    const out = await dynamoGrantStore('t', send).listForMember('42', NOW, member)
    expect(out.map((g) => g.grantId)).toEqual(['g1', 'g2'])
    expect(out[1]!.lastUsedAt).toBe('L')
  })

  it('hides unexchanged grants', async () => {
    const send = vi.fn<DocSend>(() =>
      Promise.resolve({ Items: [grant({ refreshHash: undefined })] }),
    )
    expect(await dynamoGrantStore('t', send).listForMember('42', NOW, member)).toEqual([])
  })

  it('hides fenced grants', async () => {
    const fence = '2026-12-05T10:00:00.000Z'
    const at = (createdAt: string) =>
      vi.fn<DocSend>(() => Promise.resolve({ Items: [grant({ createdAt })] }))
    const fenced = { joinedAt: JOINED, mcpFenceAt: fence }
    expect(await dynamoGrantStore('t', at(fence)).listForMember('42', NOW, fenced)).toEqual([])
    expect(
      await dynamoGrantStore('t', at('2026-12-05T10:00:00.001Z')).listForMember('42', NOW, fenced),
    ).toHaveLength(1)
    expect(
      await dynamoGrantStore('t', at('2026-12-05T09:59:59.999Z')).listForMember('42', NOW, {
        joinedAt: fence,
      }),
    ).toEqual([])
  })
})

describe('grantFenced', () => {
  const fence = '2026-12-05T10:00:00.000Z'
  it('compares with the fence and joinedAt', () => {
    expect(grantFenced(fence, { joinedAt: JOINED, mcpFenceAt: fence })).toBe(true)
    expect(grantFenced('2026-12-05T10:00:00.001Z', { joinedAt: JOINED, mcpFenceAt: fence })).toBe(
      false,
    )
    expect(grantFenced('2025-12-31T23:59:59.999Z', { joinedAt: JOINED })).toBe(true)
    expect(grantFenced('2026-01-02T00:00:00.000Z', { joinedAt: JOINED })).toBe(false)
  })
})

describe('memberUnchangedCheck', () => {
  const base = { googleSub: '42', joinedAt: JOINED, emailNorm: 'a@example.com' }

  function bareNames(expression: string) {
    return expression
      .replace(/attribute_not_exists\(#\w+\)/g, '')
      .split(/[\s=()]+/)
      .filter((t) => t !== '' && t !== 'AND' && !t.startsWith('#') && !t.startsWith(':'))
  }

  it('requires no fence when the member has none', () => {
    const { ConditionCheck: c } = memberUnchangedCheck('T', base)
    expect(c.TableName).toBe('T')
    expect(c.Key).toEqual({ pk: 'MEMBER#42', sk: 'PROFILE' })
    expect(c.ConditionExpression).toBe(
      '#s = :active AND #j = :joined AND #e = :email AND attribute_not_exists(#f)',
    )
    expect(c.ExpressionAttributeNames).toEqual({
      '#s': 'status',
      '#j': 'joinedAt',
      '#e': 'emailNorm',
      '#f': 'mcpFenceAt',
    })
    expect(c.ExpressionAttributeValues).toEqual({
      ':active': 'active',
      ':joined': JOINED,
      ':email': 'a@example.com',
    })
    expect(c.ExpressionAttributeValues).not.toHaveProperty(':fence')
    expect(bareNames(c.ConditionExpression)).toEqual([])
  })

  it('pins the fence the member was read with', () => {
    const fence = '2026-07-01T00:00:00.000Z'
    const { ConditionCheck: c } = memberUnchangedCheck('T', { ...base, mcpFenceAt: fence })
    expect(c.ConditionExpression.endsWith('#f = :fence')).toBe(true)
    expect(c.ExpressionAttributeValues[':fence']).toBe(fence)
    expect(bareNames(c.ConditionExpression)).toEqual([])
  })
})

describe('revoke', () => {
  it('deletes the grant then its slot', async () => {
    const send = vi
      .fn<DocSend>()
      .mockResolvedValueOnce({ Attributes: grant() })
      .mockResolvedValueOnce({})
    expect(await dynamoGrantStore('t', send).revoke('g1', '42')).toBe(true)
    const [first, second] = send.mock.calls.map((c) => c[0])
    expect(first).toBeInstanceOf(DeleteCommand)
    expect(input(first!).Key).toEqual({ pk: 'MCPGRANT#g1', sk: 'GRANT' })
    expect(input(first!).ConditionExpression).toContain('googleSub')
    expect(input(second!).Key).toEqual({ pk: 'MEMBER#42', sk: 'MCPSLOT#02' })
    expect(input(second!).ConditionExpression).toContain('grantId')
  })

  it('returns false without a second command when the grant condition fails', async () => {
    const send = vi.fn<DocSend>().mockRejectedValueOnce(condFail())
    expect(await dynamoGrantStore('t', send).revoke('g1', '42')).toBe(false)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('still returns true when the slot condition fails', async () => {
    const send = vi
      .fn<DocSend>()
      .mockResolvedValueOnce({ Attributes: grant() })
      .mockRejectedValueOnce(condFail())
    expect(await dynamoGrantStore('t', send).revoke('g1', '42')).toBe(true)
  })
})

describe('revokeForMember', () => {
  function fake(
    slots: string[],
    pages: string[][],
    grantDelete: (id: string) => DocOutput | Error = (id) => ({
      Attributes: grant({ grantId: id }),
    }),
  ) {
    let page = 0
    const send = vi.fn<DocSend>((command): Promise<DocOutput> => {
      const i = input(command)
      if (command instanceof QueryCommand) {
        if (i.IndexName === 'gsi1') {
          const ids = pages[page] ?? []
          page++
          return Promise.resolve({
            Items: ids.map((grantId) => ({ grantId })),
            ...(page < pages.length ? { LastEvaluatedKey: { k: page } } : {}),
          })
        }
        return Promise.resolve({
          Items: slots.map((grantId, n) => ({ grantId, sk: `MCPSLOT#0${n}` })),
        })
      }
      if (i.Key.pk.startsWith('MCPGRANT#')) {
        const result = grantDelete(i.Key.pk.slice('MCPGRANT#'.length))
        return result instanceof Error ? Promise.reject(result) : Promise.resolve(result)
      }
      return Promise.resolve({})
    })
    return send
  }

  const grantDeletes = (send: ReturnType<typeof fake>) =>
    send.mock.calls
      .map((c) => input(c[0]))
      .filter((i) => i.Key?.pk.startsWith('MCPGRANT#'))
      .map((i) => i.Key.pk)

  it('starts with a consistent query of the member slots', async () => {
    const send = fake([], [[]])
    await dynamoGrantStore('t', send).revokeForMember('42')
    const first = input(send.mock.calls[0]![0])
    expect(send.mock.calls[0]![0]).toBeInstanceOf(QueryCommand)
    expect(first.ConsistentRead).toBe(true)
    expect(first.ExpressionAttributeValues[':pk']).toBe('MEMBER#42')
    expect(first.ExpressionAttributeValues[':slot']).toBe('MCPSLOT#')
  })

  it('revokes a grant only the slots show', async () => {
    const send = fake(['g1'], [[]])
    await dynamoGrantStore('t', send).revokeForMember('42')
    expect(grantDeletes(send)).toEqual(['MCPGRANT#g1'])
  })

  it('revokes grants on every index page, and an ID found twice once', async () => {
    const send = fake(['g1'], [['g1', 'g2'], ['g3']])
    await dynamoGrantStore('t', send).revokeForMember('42')
    expect(grantDeletes(send).sort()).toEqual(['MCPGRANT#g1', 'MCPGRANT#g2', 'MCPGRANT#g3'])
  })

  it('deletes an orphan slot whose grant is gone', async () => {
    const send = fake(['g1'], [[]], () => condFail())
    await dynamoGrantStore('t', send).revokeForMember('42')
    const slotDelete = send.mock.calls
      .map((c) => input(c[0]))
      .find((i) => i.Key?.pk === 'MEMBER#42')
    expect(slotDelete?.Key.sk).toBe('MCPSLOT#00')
    expect(slotDelete?.ConditionExpression).toContain('grantId')
  })

  it('tries every grant, then throws after a double failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const send = fake([], [['g1', 'g2']], (id) =>
      id === 'g1' ? new Error('boom') : { Attributes: grant({ grantId: id }) },
    )
    const run = dynamoGrantStore('t', send).revokeForMember('42')
    await expect(run).rejects.toBeInstanceOf(ConnectionsNotClosedError)
    await expect(run).rejects.toThrow('1 connections not closed')
    expect(grantDeletes(send)).toContain('MCPGRANT#g2')
    expect(grantDeletes(send).filter((p) => p === 'MCPGRANT#g1')).toHaveLength(2)
  })

  it('resolves when a retry succeeds', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let calls = 0
    const send = fake([], [['g1']], (id) =>
      calls++ === 0 ? new Error('boom') : { Attributes: grant({ grantId: id }) },
    )
    await expect(dynamoGrantStore('t', send).revokeForMember('42')).resolves.toBeUndefined()
  })
})
