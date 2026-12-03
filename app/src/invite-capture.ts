import type { Me } from './me.js'

export const INVITE_KEY = 'shortlinks-invite'

const TOKEN = /^[A-Za-z0-9_-]{43}$/
const HASH = /^#\/invite\/([A-Za-z0-9_-]{43})$/

export function captureInvite(hash: string, storage: Pick<Storage, 'setItem'>): boolean {
  const match = HASH.exec(hash)
  if (!match?.[1]) return false
  storage.setItem(INVITE_KEY, match[1])
  return true
}

export function pendingInvite(storage: Pick<Storage, 'getItem'>): string | undefined {
  const value = storage.getItem(INVITE_KEY)
  return value !== null && TOKEN.test(value) ? value : undefined
}

export function clearInvite(storage: Pick<Storage, 'removeItem'>): void {
  storage.removeItem(INVITE_KEY)
}

export function shouldAccept(me: Me): boolean {
  return me.state === 'stranger' || me.state === 'pending' || me.state === 'rejected'
}
