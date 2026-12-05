import { describe, expect, it } from 'vitest'
import * as k from '../src/shared/mcp-table-keys.js'
import type { SiteCount } from '../src/shared/mcp-table-keys.js'

describe('mcp table keys', () => {
  it('builds the keys', () => {
    const what: SiteCount = 'TOKEN'
    expect(k.PENDING_PREFIX).toBe('PENDING#')
    expect(k.pendingRequestKey('r')).toEqual({ pk: 'PENDING#r', sk: 'PENDING' })
    expect(k.clientKey('c')).toEqual({ pk: 'CLIENT#c', sk: 'CLIENT' })
    expect(k.clientDocKey('u')).toEqual({ pk: 'CLIENTDOC#u', sk: 'DOC' })
    expect(k.memberCallsKey('42', '2026-12-05')).toEqual({ pk: 'MEMBER#42', sk: 'DAY#2026-12-05' })
    expect(k.siteCountKey('2026-12-05', what)).toEqual({ pk: 'SITE#2026-12-05', sk: 'TOKEN' })
    expect(k.grantHourKey('g1', '2026-12-05', '07').sk).toBe('HOUR#2026-12-05T07')
    expect(k.grantHourKey('g1', '2026-12-05', '07').pk).toBe('GRANT#g1')
  })
})
