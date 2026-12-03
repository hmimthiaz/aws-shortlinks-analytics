import { describe, expect, it } from 'vitest'
import type { LinkItem } from '../src/shared/link-item.js'
import {
  deriveStatus,
  flagsOf,
  hasFlags,
  isHttpUrl,
  linkOutcome,
  type LinkFlags,
  type OwnerState,
  type SafetyHold,
} from '../src/shared/link-state.js'

const hold: SafetyHold = {
  source: 'webrisk',
  threats: ['MALWARE'],
  at: '2026-12-03T00:00:00Z',
  notice: 'n',
}

function link(overrides: Partial<LinkItem> = {}): LinkItem {
  return {
    pk: 'LINK#abc',
    sk: 'LINK',
    code: 'abc',
    status: 'active',
    destination: 'https://x.test/',
    createdAt: '2026-12-01T00:00:00Z',
    ...overrides,
  }
}

const redirect = { kind: 'redirect', location: 'https://x.test/' }
const removed = { kind: 'removed' }
const disabled = { kind: 'disabled' }

describe('deriveStatus', () => {
  it('is active with no flags', () => {
    expect(deriveStatus({})).toBe('active')
  })

  it.each<LinkFlags>([
    { ownerDisabled: true },
    { adminDisabled: true },
    { safetyDisabled: hold },
    { deletedAt: 'T' },
    { purging: true },
  ])('is disabled with %o', (flags) => {
    expect(deriveStatus(flags)).toBe('disabled')
  })
})

describe('flagsOf and hasFlags', () => {
  it('reads a legacy disabled item as ownerDisabled', () => {
    expect(flagsOf(link({ status: 'disabled' }))).toEqual({ ownerDisabled: true })
  })

  it('returns no flags for an active item', () => {
    expect(flagsOf(link())).toEqual({})
  })

  it('returns only the present flags once any flag exists', () => {
    expect(flagsOf(link({ status: 'disabled', adminDisabled: true }))).toEqual({
      adminDisabled: true,
    })
  })

  it('sees deletedAt as a flag', () => {
    expect(hasFlags(link({ deletedAt: 'T' }))).toBe(true)
  })
})

describe('linkOutcome', () => {
  it('is not_found for a missing link', () => {
    expect(linkOutcome(null, 'unknown')).toEqual({ kind: 'not_found' })
  })

  it.each<[string, Partial<LinkItem>, object]>([
    ['removed status', { status: 'removed' }, removed],
    ['active, no flags', {}, redirect],
    ['legacy disabled', { status: 'disabled' }, disabled],
    ['ownerDisabled', { status: 'disabled', ownerDisabled: true }, disabled],
    ['adminDisabled', { status: 'disabled', adminDisabled: true }, removed],
    ['safetyDisabled', { status: 'disabled', safetyDisabled: hold }, removed],
    ['deletedAt', { status: 'disabled', deletedAt: 'T' }, removed],
    ['purging', { status: 'disabled', purging: true }, removed],
    [
      'ownerDisabled + adminDisabled',
      { status: 'disabled', ownerDisabled: true, adminDisabled: true },
      removed,
    ],
  ])('%s', (_name, overrides, expected) => {
    expect(linkOutcome(link(overrides), 'unknown')).toEqual(expected)
  })

  it.each<[string, Partial<LinkItem>, OwnerState, object]>([
    ['active link, active owner', {}, 'active', redirect],
    ['active link, blocked owner', {}, 'blocked', removed],
    ['active link, deleted owner', {}, 'deleted', removed],
    ['legacy disabled, blocked owner', { status: 'disabled' }, 'blocked', removed],
    [
      'ownerDisabled, active owner',
      { status: 'disabled', ownerDisabled: true },
      'active',
      disabled,
    ],
  ])('%s', (_name, overrides, owner, expected) => {
    expect(linkOutcome(link(overrides), owner)).toEqual(expected)
  })

  it.each([undefined, 'javascript:alert(1)', 'ftp://example.com/x', 'not a url'])(
    'is removed for destination %s',
    (destination) => {
      expect(linkOutcome(link({ destination }), 'unknown')).toEqual(removed)
    },
  )

  it('is removed for an unknown status', () => {
    expect(linkOutcome(link({ status: 'paused' as never }), 'unknown')).toEqual(removed)
  })
})

describe('isHttpUrl', () => {
  it('accepts https', () => {
    expect(isHttpUrl('https://a.test/')).toBe(true)
  })

  it('rejects mailto', () => {
    expect(isHttpUrl('mailto:a@b.c')).toBe(false)
  })
})
