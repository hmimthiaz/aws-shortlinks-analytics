import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import type { DocSend } from '../functions/app/dynamo.js'
import {
  blockDelete,
  blockPut,
  dynamoMemberStore,
  memberPut,
  statusUpdate,
  type MemberItem,
  blockIndexFields,
  memberSearchFields,
} from '../functions/app/member-store.js'

const now = '2026-12-03T10:00:00.000Z'
const conflict = () => new ConditionalCheckFailedException({ message: 'no', $metadata: {} })
const member: MemberItem = {
  googleSub: '111',
  email: 'A@x.test',
  emailNorm: 'a@x.test',
  status: 'active',
  joinedAt: now,
  via: 'request',
  addr: 'dig',
}

function setup() {
  const send = vi.fn<DocSend>()
  return { send, store: dynamoMemberStore('data', send) }
}

describe('member store', () => {
  it('gets a member consistently without key attributes', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({
      Item: { pk: 'MEMBER#111', sk: 'PROFILE', gsi1pk: 'a', gsi1sk: 'b', ...member },
    })
    expect(await store.get('111')).toEqual(member)
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(GetCommand)
    expect(command.input).toEqual({
      TableName: 'data',
      Key: { pk: 'MEMBER#111', sk: 'PROFILE' },
      ConsistentRead: true,
    })
    send.mockResolvedValueOnce({})
    expect(await store.get('111')).toBeUndefined()
  })

  it('builds the member put item', () => {
    expect(memberPut('data', member)).toEqual({
      Put: {
        TableName: 'data',
        Item: {
          pk: 'MEMBER#111',
          sk: 'PROFILE',
          gsi1pk: 'MEMBERS#active',
          gsi1sk: `${now}#111`,
          ...member,
          search: 'a@x.test 111',
        },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    })
  })

  it('adds the lowercase name search only when the member has a name', () => {
    const named = memberPut('data', { ...member, email: 'Ann@X.test', name: 'Ann Lee' })
    expect(named.Put?.Item).toMatchObject({ search: 'ann@x.test 111', nameSearch: 'ann lee' })
    expect(memberPut('data', member).Put?.Item).not.toHaveProperty('nameSearch')
  })

  it('answers the search fields a member is indexed by', () => {
    expect(memberSearchFields({ email: 'Ann@X.test', googleSub: '111', name: 'Ann Lee' })).toEqual({
      search: 'ann@x.test 111',
      nameSearch: 'ann lee',
    })
    expect(memberSearchFields({ email: 'a@x.test', googleSub: '111' })).toEqual({
      search: 'a@x.test 111',
    })
    expect(
      blockIndexFields({ kind: 'email', emailNorm: 'a@x.test', reason: 'Spam', createdAt: now }),
    ).toEqual({
      search: 'a@x.test spam',
      gsi1pk: 'BLOCKS',
      gsi1sk: `${now}#BLOCK#EMAIL#a@x.test`,
    })
  })

  it('strips the search attributes from every read', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({
      Item: { pk: 'MEMBER#111', sk: 'PROFILE', ...member, search: 'a', nameSearch: 'b' },
    })
    expect(await store.get('111')).toEqual(member)
    send.mockResolvedValueOnce({
      Item: {
        pk: 'BLOCK#SUB#222',
        sk: 'BLOCK',
        gsi1pk: 'BLOCKS',
        gsi1sk: 'x',
        search: '222',
        googleSub: '222',
        createdAt: now,
      },
    })
    expect(await store.getBlock('sub', '222')).toEqual({
      kind: 'sub',
      googleSub: '222',
      createdAt: now,
    })
  })

  it('sets status with a conditional update', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Attributes: { pk: 'MEMBER#111', ...member, status: 'blocked' } })
    expect((await store.setStatus('111', ['active', 'deleted'], 'blocked', now))?.status).toBe(
      'blocked',
    )
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(UpdateCommand)
    expect(command.input).toEqual({
      TableName: 'data',
      Key: { pk: 'MEMBER#111', sk: 'PROFILE' },
      UpdateExpression: 'SET #s = :to, gsi1pk = :gpk, blockedAt = :now, mcpFenceAt = :now',
      ConditionExpression: '#s IN (:f0, :f1)',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: {
        ':to': 'blocked',
        ':gpk': 'MEMBERS#blocked',
        ':now': now,
        ':f0': 'active',
        ':f1': 'deleted',
      },
      ReturnValues: 'ALL_NEW',
    })
  })

  it('removes the markers when restoring to active', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Attributes: { ...member } })
    await store.setStatus('111', ['blocked'], 'active', now)
    const input = send.mock.calls[0]![0].input as Record<string, unknown>
    expect(input.UpdateExpression).toBe(
      'SET #s = :to, gsi1pk = :gpk REMOVE blockedAt, blockedEmailNorm, deletedAt, deletedBy',
    )
    expect(input.UpdateExpression).not.toContain('mcpFenceAt')
    expect(input.ExpressionAttributeValues).toEqual({
      ':to': 'active',
      ':gpk': 'MEMBERS#active',
      ':f0': 'blocked',
    })
  })

  it('returns undefined on a status conflict and propagates other errors', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(conflict())
    expect(await store.setStatus('111', ['active'], 'deleted', now)).toBeUndefined()
    send.mockRejectedValueOnce(new Error('boom'))
    await expect(store.setStatus('111', ['active'], 'deleted', now)).rejects.toThrow('boom')
  })

  it('records who deleted the account', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Attributes: { ...member, status: 'deleted' } })
    await store.setStatus('111', ['active'], 'deleted', now, 'admin')
    const input = send.mock.calls[0]![0].input as Record<string, unknown>
    expect(input.UpdateExpression).toBe(
      'SET #s = :to, gsi1pk = :gpk, deletedAt = :now, mcpFenceAt = :now, deletedBy = :by',
    )
    expect(input.ExpressionAttributeValues).toMatchObject({ ':now': now, ':by': 'admin' })
  })

  it('restores a self-deleted account only as seen, inside the window and with no block', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    const seen = '2026-12-01T10:00:00.000Z'
    const cutoff = '2026-11-26T10:00:00.000Z'
    const emails = ['a@example.com', 'b@example.com', 'a@example.com']
    expect(await store.restoreSelfDeleted('111', emails, seen, cutoff, now)).toBe(true)
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(TransactWriteCommand)
    const absent = (pk: string) => ({
      ConditionCheck: {
        TableName: 'data',
        Key: { pk, sk: 'BLOCK' },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    })
    expect(command.input).toEqual({
      TransactItems: [
        {
          Update: {
            TableName: 'data',
            Key: { pk: 'MEMBER#111', sk: 'PROFILE' },
            UpdateExpression:
              'SET #s = :to, gsi1pk = :gpk REMOVE blockedAt, blockedEmailNorm, deletedAt, deletedBy',
            ConditionExpression:
              '#s IN (:f0) AND deletedAt = :seen AND deletedBy <> :admin AND deletedAt > :cutoff',
            ExpressionAttributeNames: { '#s': 'status' },
            ExpressionAttributeValues: {
              ':to': 'active',
              ':gpk': 'MEMBERS#active',
              ':f0': 'deleted',
              ':seen': seen,
              ':admin': 'admin',
              ':cutoff': cutoff,
            },
          },
        },
        absent('BLOCK#SUB#111'),
        absent('BLOCK#EMAIL#a@example.com'),
        absent('BLOCK#EMAIL#b@example.com'),
      ],
    })
  })

  it('refuses the restore only when a condition failed, and rethrows other errors', async () => {
    const { send, store } = setup()
    const cancelled = (...codes: string[]) =>
      new TransactionCanceledException({
        message: 'no',
        $metadata: {},
        CancellationReasons: codes.map((Code) => ({ Code })),
      })
    send.mockRejectedValueOnce(cancelled('None', 'ConditionalCheckFailed'))
    expect(await store.restoreSelfDeleted('111', [], 's', 'c', now)).toBe(false)
    send.mockRejectedValueOnce(cancelled('TransactionConflict', 'None'))
    await expect(store.restoreSelfDeleted('111', [], 's', 'c', now)).rejects.toThrow('no')
    send.mockRejectedValueOnce(new Error('boom'))
    await expect(store.restoreSelfDeleted('111', [], 's', 'c', now)).rejects.toThrow('boom')
  })

  it('builds the status transaction item', () => {
    const item = statusUpdate('data', '111', ['active'], 'deleted', now)
    expect(item.Update?.UpdateExpression).toBe(
      'SET #s = :to, gsi1pk = :gpk, deletedAt = :now, mcpFenceAt = :now',
    )
    expect(item.Update?.ConditionExpression).toBe('#s IN (:f0)')
  })

  it('sets admin fields', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Attributes: { ...member } })
    await store.setAdminFields('111', { invitesOff: false, extraInvites: 3 })
    expect(send.mock.calls[0]![0].input).toEqual({
      TableName: 'data',
      Key: { pk: 'MEMBER#111', sk: 'PROFILE' },
      UpdateExpression: 'SET extraInvites = :extra REMOVE invitesOff',
      ConditionExpression: 'attribute_exists(pk)',
      ExpressionAttributeValues: { ':extra': 3 },
      ReturnValues: 'ALL_NEW',
    })
    send.mockResolvedValueOnce({ Attributes: { ...member } })
    await store.setAdminFields('111', { invitesOff: true })
    const input = send.mock.calls[1]![0].input as Record<string, unknown>
    expect(input.UpdateExpression).toBe('SET invitesOff = :off')
    expect(input.ExpressionAttributeValues).toEqual({ ':off': 'admin' })
    await expect(store.setAdminFields('111', {})).rejects.toThrow()
  })

  it('lists members by status through the index', async () => {
    const { send, store } = setup()
    const last = { pk: 'MEMBER#1', sk: 'PROFILE', gsi1pk: 'MEMBERS#blocked', gsi1sk: 'x#1' }
    send.mockResolvedValueOnce({ Items: [{ ...last, ...member }], LastEvaluatedKey: last })
    const page = await store.listByStatus('blocked')
    expect(page).toEqual({ members: [member], nextKey: last })
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(QueryCommand)
    expect(command.input).toEqual({
      TableName: 'data',
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk',
      ExpressionAttributeValues: { ':pk': 'MEMBERS#blocked' },
      ScanIndexForward: false,
      Limit: 100,
    })
  })

  it('filters a member list by via and search over email, id and name', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    await store.listByStatus('active', undefined, { via: 'invite', q: 'sara' })
    expect(send.mock.calls[0]![0].input).toEqual({
      TableName: 'data',
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk',
      FilterExpression: '(#via = :via) AND ((contains(#search, :q) OR contains(nameSearch, :q)))',
      ExpressionAttributeNames: { '#via': 'via', '#search': 'search' },
      ExpressionAttributeValues: { ':pk': 'MEMBERS#active', ':via': 'invite', ':q': 'sara' },
      ScanIndexForward: false,
      Limit: 100,
    })
  })

  it('counts the members of a status', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Count: 4 })
    expect(await store.countByStatus('blocked')).toBe(4)
    expect(send.mock.calls[0]![0].input).toMatchObject({
      Select: 'COUNT',
      ExpressionAttributeValues: { ':pk': 'MEMBERS#blocked' },
    })
  })

  it('puts a block once and reports a conflict', async () => {
    const { send, store } = setup()
    const block = { kind: 'sub' as const, googleSub: '222', createdAt: now }
    send.mockResolvedValueOnce({})
    expect(await store.putBlock(block)).toBe(true)
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(PutCommand)
    expect(command.input).toEqual({
      TableName: 'data',
      Item: {
        pk: 'BLOCK#SUB#222',
        sk: 'BLOCK',
        gsi1pk: 'BLOCKS',
        gsi1sk: `${now}#BLOCK#SUB#222`,
        search: '222',
        googleSub: '222',
        createdAt: now,
      },
      ConditionExpression: 'attribute_not_exists(pk)',
    })
    send.mockRejectedValueOnce(conflict())
    expect(await store.putBlock(block)).toBe(false)
  })

  it('deletes a block and reports an absent one', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    expect(await store.deleteBlock('email', 'a@x.test')).toBe(true)
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(DeleteCommand)
    expect(command.input).toEqual({
      TableName: 'data',
      Key: { pk: 'BLOCK#EMAIL#a@x.test', sk: 'BLOCK' },
      ConditionExpression: 'attribute_exists(pk)',
    })
    send.mockRejectedValueOnce(conflict())
    expect(await store.deleteBlock('email', 'a@x.test')).toBe(false)
  })

  it('derives the block kind on read', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({
      Item: { pk: 'BLOCK#SUB#222', sk: 'BLOCK', googleSub: '222', createdAt: now },
    })
    expect(await store.getBlock('sub', '222')).toEqual({
      kind: 'sub',
      googleSub: '222',
      createdAt: now,
    })
    expect(send.mock.calls[0]![0].input).toMatchObject({ ConsistentRead: true })
  })

  it('lists blocks newest first through the BLOCKS index', async () => {
    const { send, store } = setup()
    const row = (n: number) => ({
      pk: `BLOCK#EMAIL#${n}`,
      sk: 'BLOCK',
      gsi1pk: 'BLOCKS',
      gsi1sk: `x#BLOCK#EMAIL#${n}`,
      search: String(n),
      emailNorm: String(n),
      createdAt: now,
    })
    send.mockResolvedValueOnce({ Items: Array.from({ length: 26 }, (_, n) => row(n)) })
    const page = await store.listBlocks({})
    expect(page.blocks).toHaveLength(25)
    expect(page.blocks[0]).toEqual({ kind: 'email', emailNorm: '0', createdAt: now })
    const { pk, sk, gsi1pk, gsi1sk } = row(24)
    expect(page.nextKey).toEqual({ pk, sk, gsi1pk, gsi1sk })
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(QueryCommand)
    expect(command.input).toEqual({
      TableName: 'data',
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk',
      ExpressionAttributeValues: { ':pk': 'BLOCKS' },
      ScanIndexForward: false,
      Limit: 25,
    })
  })

  it.each([
    ['sub', 'BLOCK#SUB#'],
    ['email', 'BLOCK#EMAIL#'],
  ] as const)('filters blocks by kind %s and search', async (kind, prefix) => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({ Items: [] })
    await store.listBlocks({ kind, q: 'spam' })
    expect(send.mock.calls[0]![0].input).toMatchObject({
      FilterExpression: '(begins_with(pk, :kindPrefix)) AND (contains(#search, :q))',
      ExpressionAttributeNames: { '#search': 'search' },
      ExpressionAttributeValues: { ':pk': 'BLOCKS', ':kindPrefix': prefix, ':q': 'spam' },
    })
  })

  it('builds block transaction items', () => {
    const block = { kind: 'email' as const, emailNorm: 'a@x.test', createdAt: now }
    expect(blockPut('data', block)).toEqual({
      Put: {
        TableName: 'data',
        Item: {
          pk: 'BLOCK#EMAIL#a@x.test',
          sk: 'BLOCK',
          gsi1pk: 'BLOCKS',
          gsi1sk: `${now}#BLOCK#EMAIL#a@x.test`,
          search: 'a@x.test',
          emailNorm: 'a@x.test',
          createdAt: now,
        },
      },
    })
    expect(blockDelete('data', 'sub', '222')).toEqual({
      Delete: { TableName: 'data', Key: { pk: 'BLOCK#SUB#222', sk: 'BLOCK' } },
    })
  })
})

describe('member profile', () => {
  it('stores a newer sign-in profile and never an older one', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    await store.updateProfile(
      '111',
      { name: 'Ann Lee', picture: 'https://lh3.googleusercontent.com/a' },
      1700,
    )
    const command = send.mock.calls[0]![0] as UpdateCommand
    expect(command).toBeInstanceOf(UpdateCommand)
    expect(command.input).toMatchObject({
      TableName: 'data',
      Key: { pk: 'MEMBER#111', sk: 'PROFILE' },
      UpdateExpression:
        'SET profileAt = :t, #name = :name, picture = :picture, nameSearch = :nameSearch',
      ConditionExpression:
        'attribute_exists(pk) AND (attribute_not_exists(profileAt) OR profileAt < :t)',
      ExpressionAttributeNames: { '#name': 'name' },
      ExpressionAttributeValues: {
        ':t': 1700,
        ':name': 'Ann Lee',
        ':nameSearch': 'ann lee',
        ':picture': 'https://lh3.googleusercontent.com/a',
      },
    })
  })

  it('removes a name or picture the sign-in no longer has', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({})
    await store.updateProfile('111', {}, 1700)
    const command = send.mock.calls[0]![0] as UpdateCommand
    expect(command.input.UpdateExpression).toBe(
      'SET profileAt = :t REMOVE #name, picture, nameSearch',
    )
  })

  it('ignores a missing member or an older sign-in', async () => {
    const { send, store } = setup()
    send.mockRejectedValueOnce(conflict())
    await expect(store.updateProfile('111', { name: 'A' }, 1)).resolves.toBeUndefined()
  })

  it('reads the profiles of distinct people in one batch', async () => {
    const { send, store } = setup()
    send.mockResolvedValueOnce({
      Responses: {
        data: [
          { googleSub: '111', email: '111@example.com', name: 'N111', status: 'active' },
          { googleSub: '333', email: '333@example.com', status: 'blocked' },
        ],
      },
    })
    const found = await store.profiles(['111', '222', '111', '333'])
    expect(send).toHaveBeenCalledTimes(1)
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(BatchGetCommand)
    expect(command.input).toEqual({
      RequestItems: {
        data: {
          Keys: [
            { pk: 'MEMBER#111', sk: 'PROFILE' },
            { pk: 'MEMBER#222', sk: 'PROFILE' },
            { pk: 'MEMBER#333', sk: 'PROFILE' },
          ],
          ProjectionExpression: 'googleSub, email, #name, picture, #status',
          ExpressionAttributeNames: { '#name': 'name', '#status': 'status' },
        },
      },
    })
    expect([...found.entries()]).toEqual([
      ['111', { email: '111@example.com', name: 'N111', status: 'active' }],
      ['333', { email: '333@example.com', status: 'blocked' }],
    ])
  })

  it('reads profiles 100 keys a call', async () => {
    const { send, store } = setup()
    send.mockResolvedValue({ Responses: { data: [] } })
    await store.profiles(Array.from({ length: 150 }, (_, i) => String(i)))
    expect(send).toHaveBeenCalledTimes(2)
    const keysOf = (call: number) =>
      (send.mock.calls[call]![0] as BatchGetCommand).input.RequestItems!.data!.Keys!
    expect(keysOf(0)).toHaveLength(100)
    expect(keysOf(1)).toHaveLength(50)
  })

  it('retries unprocessed profile keys and fails after a few attempts', async () => {
    const { send, store } = setup()
    const left = { data: { Keys: [{ pk: 'MEMBER#222', sk: 'PROFILE' }] } }
    send
      .mockResolvedValueOnce({
        Responses: { data: [{ googleSub: '111', email: '111@example.com' }] },
        UnprocessedKeys: left,
      })
      .mockResolvedValueOnce({
        Responses: { data: [{ googleSub: '222', email: '222@example.com' }] },
      })
    const found = await store.profiles(['111', '222'])
    expect([...found.keys()]).toEqual(['111', '222'])
    const retry = (send.mock.calls[1]![0] as BatchGetCommand).input.RequestItems!.data!
    expect(retry.Keys).toEqual([{ pk: 'MEMBER#222', sk: 'PROFILE' }])
    send.mockReset()
    send.mockResolvedValue({ UnprocessedKeys: left })
    await expect(store.profiles(['222'])).rejects.toThrow('member profiles left unread')
    expect(send).toHaveBeenCalledTimes(4)
  })
})
