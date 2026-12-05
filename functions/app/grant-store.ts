import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import type { GrantItem } from '../../src/shared/mcp-oauth.js'
import { errorName } from '../../src/shared/error-name.js'
import {
  GRANT_SLOT_PREFIX,
  grantKey,
  grantSlotKey,
  INDEX_NAME,
  memberKey,
  memberPartition,
  type ItemKey,
} from '../../src/shared/table-keys.js'
import { ignoreConditionFailed, type DocSend } from './dynamo.js'
import type { MemberItem } from './member-store.js'

export interface GrantView {
  grantId: string
  clientName: string
  clientDomain: string
  createdAt: string
  lastUsedAt?: string
}

export class ConnectionsNotClosedError extends Error {}

export interface GrantStore {
  get(grantId: string): Promise<GrantItem | undefined>
  listForMember(
    googleSub: string,
    now: number,
    member: Pick<MemberItem, 'joinedAt' | 'mcpFenceAt'>,
  ): Promise<GrantView[]>
  revoke(grantId: string, googleSub: string): Promise<boolean>
  revokeForMember(googleSub: string): Promise<void>
}

type FenceFields = Pick<MemberItem, 'joinedAt' | 'mcpFenceAt'>

export function grantFenced(createdAt: string, member: FenceFields): boolean {
  if (member.mcpFenceAt !== undefined && createdAt <= member.mcpFenceAt) return true
  return createdAt < member.joinedAt
}

export function memberUnchangedCheck(
  tableName: string,
  member: Pick<MemberItem, 'googleSub' | 'joinedAt' | 'emailNorm' | 'mcpFenceAt'>,
) {
  const values: Record<string, unknown> = {
    ':active': 'active',
    ':joined': member.joinedAt,
    ':email': member.emailNorm,
  }
  let fence = 'attribute_not_exists(#f)'
  if (member.mcpFenceAt !== undefined) {
    fence = '#f = :fence'
    values[':fence'] = member.mcpFenceAt
  }
  return {
    ConditionCheck: {
      TableName: tableName,
      Key: memberKey(member.googleSub),
      ConditionExpression: `#s = :active AND #j = :joined AND #e = :email AND ${fence}`,
      ExpressionAttributeNames: {
        '#s': 'status',
        '#j': 'joinedAt',
        '#e': 'emailNorm',
        '#f': 'mcpFenceAt',
      },
      ExpressionAttributeValues: values,
    },
  }
}

export function dynamoGrantStore(tableName: string, send: DocSend): GrantStore {
  async function queryAll(input: ConstructorParameters<typeof QueryCommand>[0]) {
    const items: Record<string, unknown>[] = []
    let startKey: Record<string, unknown> | undefined
    do {
      const out = await send(new QueryCommand({ ...input, ExclusiveStartKey: startKey }))
      items.push(...(out.Items ?? []))
      startKey = out.LastEvaluatedKey
    } while (startKey)
    return items
  }

  async function deleteSlot(key: ItemKey, grantId: string) {
    try {
      await send(
        new DeleteCommand({
          TableName: tableName,
          Key: key,
          ConditionExpression: 'grantId = :g',
          ExpressionAttributeValues: { ':g': grantId },
        }),
      )
    } catch (error) {
      ignoreConditionFailed(error)
    }
  }

  async function revoke(grantId: string, googleSub: string): Promise<boolean> {
    let old: Record<string, unknown> | undefined
    try {
      const out = await send(
        new DeleteCommand({
          TableName: tableName,
          Key: grantKey(grantId),
          ConditionExpression: 'googleSub = :s',
          ExpressionAttributeValues: { ':s': googleSub },
          ReturnValues: 'ALL_OLD',
        }),
      )
      old = out.Attributes
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return false
      throw error
    }
    if (old === undefined) return false
    await deleteSlot(grantSlotKey(googleSub, (old as unknown as GrantItem).slot), grantId)
    return true
  }

  async function slotGrants(googleSub: string): Promise<Map<string, string>> {
    const slots = await queryAll({
      TableName: tableName,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :slot)',
      ExpressionAttributeValues: { ':pk': memberPartition(googleSub), ':slot': GRANT_SLOT_PREFIX },
      ConsistentRead: true,
    })
    const byGrant = new Map<string, string>()
    for (const slot of slots) byGrant.set(slot.grantId as string, slot.sk as string)
    return byGrant
  }

  async function indexGrantIds(googleSub: string): Promise<string[]> {
    const items = await queryAll({
      TableName: tableName,
      IndexName: INDEX_NAME,
      KeyConditionExpression: 'gsi1pk = :pk',
      ExpressionAttributeValues: { ':pk': `MCPGRANTS#${googleSub}` },
    })
    return items.map((item) => item.grantId as string)
  }

  async function revokeOne(googleSub: string, grantId: string, slotSk: string | undefined) {
    const revoked = await revoke(grantId, googleSub)
    if (!revoked && slotSk !== undefined)
      await deleteSlot({ pk: memberPartition(googleSub), sk: slotSk }, grantId)
  }

  return {
    async get(grantId) {
      const out = await send(
        new GetCommand({ TableName: tableName, Key: grantKey(grantId), ConsistentRead: true }),
      )
      return out.Item as GrantItem | undefined
    },

    async listForMember(googleSub, now, member) {
      const items = (await queryAll({
        TableName: tableName,
        IndexName: INDEX_NAME,
        KeyConditionExpression: 'gsi1pk = :pk',
        ExpressionAttributeValues: { ':pk': `MCPGRANTS#${googleSub}` },
        ScanIndexForward: false,
      })) as unknown as GrantItem[]
      return items
        .filter(
          (item) =>
            item.expiresAt > now &&
            item.refreshHash !== undefined &&
            !grantFenced(item.createdAt, member),
        )
        .map((item) => ({
          grantId: item.grantId,
          clientName: item.clientName,
          clientDomain: item.clientDomain,
          createdAt: item.createdAt,
          ...(item.lastUsedAt === undefined ? {} : { lastUsedAt: item.lastUsedAt }),
        }))
    },

    revoke,

    async revokeForMember(googleSub) {
      const slots = await slotGrants(googleSub)
      const ids = new Set([...slots.keys(), ...(await indexGrantIds(googleSub))])
      let failed = 0
      for (const grantId of ids) {
        const slotSk = slots.get(grantId)
        try {
          await revokeOne(googleSub, grantId, slotSk)
        } catch (first) {
          console.error('Closing a connection failed, retrying', { error: errorName(first) })
          try {
            await revokeOne(googleSub, grantId, slotSk)
          } catch (second) {
            console.error('Closing a connection failed', { error: errorName(second) })
            failed++
          }
        }
      }
      if (failed > 0) throw new ConnectionsNotClosedError(`${failed} connections not closed`)
    },
  }
}
