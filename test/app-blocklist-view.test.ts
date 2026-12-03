import { describe, expect, it } from 'vitest'
import { canReenable, entryValueError, linksText, rowSummary } from '../app/src/blocklist-view.js'

const BASE = {
  entryId: 'abcdefghijkl',
  kind: 'domain' as const,
  value: 'example.com',
  type: 'spam',
  reason: 'Spam',
  addedBy: 'admin@example.org',
  createdAt: '2026-12-01T00:00:00.000Z',
}

describe('linksText', () => {
  it('uses the singular for one link', () => {
    expect(linksText(1)).toBe('1 link')
    expect(linksText(0)).toBe('0 links')
    expect(linksText(12)).toBe('12 links')
  })
})

describe('entryValueError', () => {
  it('accepts a plain domain', () => {
    expect(entryValueError('domain', 'example.org', 'example.com')).toBe('')
  })

  it('refuses a domain with a scheme', () => {
    expect(entryValueError('domain', 'https://example.org', 'example.com')).not.toBe('')
  })

  it('refuses the own domain and its subdomains', () => {
    expect(entryValueError('domain', 'EXAMPLE.com', 'example.com')).toBe(
      'You can’t block example.com itself.',
    )
    expect(entryValueError('domain', 'app.example.com', 'example.com')).toBe(
      'You can’t block example.com itself.',
    )
  })

  it('checks an address like a destination', () => {
    expect(entryValueError('address', 'https://example.org/page', 'example.com')).toBe('')
    expect(entryValueError('address', 'example.org/page', 'example.com')).not.toBe('')
  })
})

describe('rowSummary', () => {
  it('has no summary while a draft is counting', () => {
    expect(rowSummary({ ...BASE, state: 'preview' })).toBeUndefined()
  })

  it('says how many links a draft would disable', () => {
    expect(rowSummary({ ...BASE, state: 'preview', previewCount: 1 })).toBe('Would disable 1 link')
  })

  it('says how many links an active entry disabled', () => {
    expect(rowSummary({ ...BASE, state: 'active', disabledCount: 3 })).toBe('Disabled 3 links')
    expect(rowSummary({ ...BASE, state: 'active' })).toBe('Disabled 0 links')
  })

  it('has no summary for a removed entry', () => {
    expect(rowSummary({ ...BASE, state: 'removed', disabledCount: 3 })).toBeUndefined()
  })
})

describe('canReenable', () => {
  it('offers re-enable for a removed entry that disabled links', () => {
    expect(canReenable({ ...BASE, state: 'removed', disabledCount: 3 })).toBe(true)
  })

  it('hides re-enable when the removed entry disabled no links', () => {
    expect(canReenable({ ...BASE, state: 'removed', disabledCount: 0 })).toBe(false)
    expect(canReenable({ ...BASE, state: 'removed' })).toBe(false)
  })

  it('hides re-enable for an entry still enforced', () => {
    expect(canReenable({ ...BASE, state: 'active', disabledCount: 3 })).toBe(false)
  })
})
