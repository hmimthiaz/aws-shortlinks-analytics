import { describe, expect, it } from 'vitest'
import { linkNotice, liveSwitchText } from '../app/src/link-form-view.js'

const webrisk = { source: 'webrisk' as const, notice: 'Flagged by Web Risk.', at: '2026-11-10' }

describe('linkNotice', () => {
  it('puts deleted before a safety hold', () => {
    expect(linkNotice({ status: 'disabled', deletedAt: 'x', safetyDisabled: webrisk })).toBe(
      'deleted',
    )
  })

  it('names a blocklist hold apart from other holds', () => {
    const hold = { ...webrisk, source: 'blocklist' as const }
    expect(linkNotice({ status: 'disabled', safetyDisabled: hold })).toBe('hold-blocklist')
  })

  it('puts a safety hold before an admin disable', () => {
    expect(linkNotice({ status: 'disabled', safetyDisabled: webrisk, adminDisabled: true })).toBe(
      'hold',
    )
  })

  it('maps the remaining states in order', () => {
    expect(linkNotice({ status: 'disabled', adminDisabled: true, ownerDisabled: true })).toBe(
      'admin',
    )
    expect(linkNotice({ status: 'removed', ownerDisabled: true })).toBe('removed')
    expect(linkNotice({ status: 'disabled', ownerDisabled: true })).toBe('paused')
    expect(linkNotice({ status: 'active' })).toBe('none')
  })
})

describe('liveSwitchText', () => {
  it('names a live link and how to pause it', () => {
    expect(liveSwitchText(false)).toEqual({
      title: 'Link is live',
      text: 'Switch off to pause it: visitors see a “link disabled” page. You can switch it back on any time.',
    })
  })

  it('names a paused link and how to resume it', () => {
    expect(liveSwitchText(true)).toEqual({
      title: 'Link is paused',
      text: 'Switch on to start redirecting visitors again.',
    })
  })
})
