import { describe, expect, it } from 'vitest'
import * as k from '../src/shared/table-keys.js'

describe('table keys', () => {
  it('builds index keys', () => {
    expect(k.linkIndexKey('123', '2026-12-03T10:00:00.000Z', 'abc')).toEqual({
      gsi1pk: 'OWNER#123',
      gsi1sk: '2026-12-03T10:00:00.000Z#abc',
    })
    expect(k.allLinksIndexKey('2026-12-03T10:00:00.000Z', 'abc')).toEqual({
      gsi2pk: 'LINK',
      gsi2sk: '2026-12-03T10:00:00.000Z#abc',
    })
    expect(k.blocksIndexKey('T', 'BLOCK#SUB#9')).toEqual({
      gsi1pk: 'BLOCKS',
      gsi1sk: 'T#BLOCK#SUB#9',
    })
    expect(k.memberIndexKey('active', 'T', '9')).toEqual({
      gsi1pk: 'MEMBERS#active',
      gsi1sk: 'T#9',
    })
    expect(k.inviteIndexKey('9', 'T', 'i')).toEqual({ gsi1pk: 'INVITER#9', gsi1sk: 'T#i' })
    expect(k.requestIndexKey('pending', 'T', '9')).toEqual({
      gsi1pk: 'REQUESTS#pending',
      gsi1sk: 'T#9',
    })
  })

  it('builds item keys', () => {
    expect(k.memberKey('9')).toEqual({ pk: 'MEMBER#9', sk: 'PROFILE' })
    expect(k.slotKey('9', 3).sk).toBe('SLOT#03')
    expect(k.inviteKey('i')).toEqual({ pk: 'INVITE#i', sk: 'INVITE' })
    expect(k.addrKey('d')).toEqual({ pk: 'ADDR#d', sk: 'ADDR' })
    expect(k.blockBySubKey('9')).toEqual({ pk: 'BLOCK#SUB#9', sk: 'BLOCK' })
    expect(k.blockByEmailKey('a@gmail.com')).toEqual({ pk: 'BLOCK#EMAIL#a@gmail.com', sk: 'BLOCK' })
    expect(k.requestKey('9')).toEqual({ pk: 'REQUEST#9', sk: 'REQUEST' })
    expect(k.memberDayKey('9', '2026-12-03')).toEqual({ pk: 'MEMBER#9', sk: 'DAY#2026-12-03' })
    expect(k.checkLeaseKey('9')).toEqual({ pk: 'MEMBER#9', sk: 'LOCK#CHECK' })
    expect(k.siteChecksKey('2026-12-03')).toEqual({ pk: 'COUNT#2026-12-03', sk: 'CHECKS' })
    expect(k.inviteEmailsKey('2026-12-03')).toEqual({ pk: 'COUNT#2026-12-03', sk: 'INVITE-EMAILS' })
    expect(k.blocklistEntryKey('e1')).toEqual({ pk: 'BLOCKLIST', sk: 'ENTRY#e1' })
    expect(k.jobStateKey('cleanup')).toEqual({ pk: 'JOB#cleanup', sk: 'STATE' })
  })

  it('rejects bad slots', () => {
    expect(() => k.slotKey('9', 100)).toThrow(RangeError)
    expect(() => k.slotKey('9', 1.5)).toThrow(RangeError)
  })

  it('exposes constants and shared partition', () => {
    expect(k.INDEX_NAME).toBe('gsi1')
    expect(k.ALL_LINKS_INDEX).toBe('gsi2')
    expect(k.memberPartition('9')).toBe(k.memberKey('9').pk)
    expect(k.linkKey('abc')).toEqual({ pk: 'LINK#abc', sk: 'LINK' })
  })

  it('builds contact message keys', () => {
    expect(k.messageKey('m1')).toEqual({ pk: 'MESSAGE#m1', sk: 'MESSAGE' })
    expect(k.messageIndexKey('2026-12-04T10:00:00.000Z', 'm1')).toEqual({
      gsi1pk: k.MESSAGES_INDEX_PK,
      gsi1sk: '2026-12-04T10:00:00.000Z#m1',
    })
    expect(k.MESSAGES_INDEX_PK).toBe('MESSAGES')
    expect(k.contactCountKey('2026-12-04')).toEqual({ pk: 'COUNT#2026-12-04', sk: 'CONTACT' })
  })

  it('builds the MCP grant keys', () => {
    expect(k.GRANT_SLOT_PREFIX).toBe('MCPSLOT#')
    expect(k.grantKey('g1')).toEqual({ pk: 'MCPGRANT#g1', sk: 'GRANT' })
    expect(k.grantIndexKey('42', '2026-12-05T00:00:00.000Z', 'g1')).toEqual({
      gsi1pk: 'MCPGRANTS#42',
      gsi1sk: '2026-12-05T00:00:00.000Z#g1',
    })
    expect(k.grantSlotKey('42', 3)).toEqual({ pk: 'MEMBER#42', sk: 'MCPSLOT#03' })
    expect(() => k.grantSlotKey('42', 10)).toThrow(RangeError)
    expect(k.authCodeKey('h')).toEqual({ pk: 'MCPCODE#h', sk: 'CODE' })
  })
})
