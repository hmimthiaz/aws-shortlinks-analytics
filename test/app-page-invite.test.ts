import { describe, expect, it } from 'vitest'
import {
  INVITE_KEY,
  captureInvite,
  clearInvite,
  pendingInvite,
  shouldAccept,
} from '../app/src/invite-capture.js'
import type { Me, MeState } from '../app/src/me.js'

const TOKEN = 'A'.repeat(43)

function fakeStorage() {
  const map = new Map<string, string>()
  return {
    map,
    setItem: (k: string, v: string) => void map.set(k, v),
    getItem: (k: string) => map.get(k) ?? null,
    removeItem: (k: string) => void map.delete(k),
  }
}

describe('invite capture', () => {
  it('stores a well-formed invite hash', () => {
    const s = fakeStorage()
    expect(captureInvite(`#/invite/${TOKEN}`, s)).toBe(true)
    expect(s.map.get(INVITE_KEY)).toBe(TOKEN)
  })

  it('ignores anything else', () => {
    for (const hash of ['#/invite/abc', `#/invite/${TOKEN}/x`, '#/links']) {
      const s = fakeStorage()
      expect(captureInvite(hash, s)).toBe(false)
      expect(s.map.size).toBe(0)
    }
  })

  it('reads, validates and clears the stored token', () => {
    const s = fakeStorage()
    s.setItem(INVITE_KEY, TOKEN)
    expect(pendingInvite(s)).toBe(TOKEN)
    s.setItem(INVITE_KEY, '<script>')
    expect(pendingInvite(s)).toBeUndefined()
    clearInvite(s)
    expect(s.map.has(INVITE_KEY)).toBe(false)
  })

  it('accepts only for stranger, pending and rejected', () => {
    const accepts = (state: MeState) => shouldAccept({ state } as Me)
    expect(['stranger', 'pending', 'rejected'].map((s) => accepts(s as MeState))).toEqual([
      true,
      true,
      true,
    ])
    expect(['member', 'blocked', 'deleted'].map((s) => accepts(s as MeState))).toEqual([
      false,
      false,
      false,
    ])
  })
})
