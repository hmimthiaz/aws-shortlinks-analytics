export { linkKey } from './link-item.js'

export const INDEX_NAME = 'gsi1'
export const BLOCKLIST_PK = 'BLOCKLIST'

export interface ItemKey {
  pk: string
  sk: string
}
export interface IndexKey {
  gsi1pk: string
  gsi1sk: string
}
export type MemberStatus = 'active' | 'blocked' | 'deleted'
export type RequestState = 'pending' | 'rejected'

export function linkIndexKey(ownerId: string, createdAt: string, code: string): IndexKey {
  return { gsi1pk: `OWNER#${ownerId}`, gsi1sk: `${createdAt}#${code}` }
}

export const ALL_LINKS_INDEX = 'gsi2'
interface AllLinksIndexKey {
  gsi2pk: 'LINK'
  gsi2sk: string
}

export function allLinksIndexKey(createdAt: string, code: string): AllLinksIndexKey {
  return { gsi2pk: 'LINK', gsi2sk: `${createdAt}#${code}` }
}

const BLOCKS_INDEX_PK = 'BLOCKS'

export function blocksIndexKey(createdAt: string, pk: string): IndexKey {
  return { gsi1pk: BLOCKS_INDEX_PK, gsi1sk: `${createdAt}#${pk}` }
}

export function memberPartition(googleSub: string): string {
  return `MEMBER#${googleSub}`
}

export function memberKey(googleSub: string): ItemKey {
  return { pk: memberPartition(googleSub), sk: 'PROFILE' }
}

export function memberIndexKey(
  status: MemberStatus,
  joinedAt: string,
  googleSub: string,
): IndexKey {
  return { gsi1pk: `MEMBERS#${status}`, gsi1sk: `${joinedAt}#${googleSub}` }
}

export function slotKey(googleSub: string, slot: number): ItemKey {
  if (!Number.isInteger(slot) || slot < 0 || slot > 99) {
    throw new RangeError('slot must be an integer from 0 to 99')
  }
  return { pk: memberPartition(googleSub), sk: `SLOT#${String(slot).padStart(2, '0')}` }
}

export const GRANT_SLOT_PREFIX = 'MCPSLOT#'

export function grantKey(grantId: string): ItemKey {
  return { pk: `MCPGRANT#${grantId}`, sk: 'GRANT' }
}

export function grantIndexKey(googleSub: string, createdAt: string, grantId: string): IndexKey {
  return { gsi1pk: `MCPGRANTS#${googleSub}`, gsi1sk: `${createdAt}#${grantId}` }
}

export function grantSlotKey(googleSub: string, slot: number): ItemKey {
  if (!Number.isInteger(slot) || slot < 0 || slot > 9) {
    throw new RangeError('slot must be an integer from 0 to 9')
  }
  return {
    pk: memberPartition(googleSub),
    sk: `${GRANT_SLOT_PREFIX}${String(slot).padStart(2, '0')}`,
  }
}

export function authCodeKey(codeHash: string): ItemKey {
  return { pk: `MCPCODE#${codeHash}`, sk: 'CODE' }
}

export function inviteKey(inviteId: string): ItemKey {
  return { pk: `INVITE#${inviteId}`, sk: 'INVITE' }
}

export function inviteIndexKey(inviterSub: string, sentAt: string, inviteId: string): IndexKey {
  return { gsi1pk: `INVITER#${inviterSub}`, gsi1sk: `${sentAt}#${inviteId}` }
}

export function addrKey(digest: string): ItemKey {
  return { pk: `ADDR#${digest}`, sk: 'ADDR' }
}

export function blockBySubKey(googleSub: string): ItemKey {
  return { pk: `BLOCK#SUB#${googleSub}`, sk: 'BLOCK' }
}

export function blockByEmailKey(emailNorm: string): ItemKey {
  return { pk: `BLOCK#EMAIL#${emailNorm}`, sk: 'BLOCK' }
}

export function requestKey(googleSub: string): ItemKey {
  return { pk: `REQUEST#${googleSub}`, sk: 'REQUEST' }
}

export function requestIndexKey(
  state: RequestState,
  createdAt: string,
  googleSub: string,
): IndexKey {
  return { gsi1pk: `REQUESTS#${state}`, gsi1sk: `${createdAt}#${googleSub}` }
}

export function memberDayKey(googleSub: string, date: string): ItemKey {
  return { pk: memberPartition(googleSub), sk: `DAY#${date}` }
}

export function checkLeaseKey(googleSub: string): ItemKey {
  return { pk: memberPartition(googleSub), sk: 'LOCK#CHECK' }
}

export function siteChecksKey(date: string): ItemKey {
  return { pk: `COUNT#${date}`, sk: 'CHECKS' }
}

export const MESSAGES_INDEX_PK = 'MESSAGES'

export function messageKey(id: string): ItemKey {
  return { pk: `MESSAGE#${id}`, sk: 'MESSAGE' }
}

export function messageIndexKey(receivedAt: string, id: string): IndexKey {
  return { gsi1pk: MESSAGES_INDEX_PK, gsi1sk: `${receivedAt}#${id}` }
}

export function contactCountKey(date: string): ItemKey {
  return { pk: `COUNT#${date}`, sk: 'CONTACT' }
}

export function submissionKey(id: string): ItemKey {
  return { pk: `SUBMISSION#${id}`, sk: 'SUBMISSION' }
}

export function inviteEmailsKey(date: string): ItemKey {
  return { pk: `COUNT#${date}`, sk: 'INVITE-EMAILS' }
}

export function blocklistEntryKey(entryId: string): ItemKey {
  return { pk: BLOCKLIST_PK, sk: `ENTRY#${entryId}` }
}

export function jobStateKey(name: string): ItemKey {
  return { pk: `JOB#${name}`, sk: 'STATE' }
}
