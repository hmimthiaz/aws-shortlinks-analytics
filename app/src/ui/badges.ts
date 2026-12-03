import { h } from '../dom.js'
import { icon, type IconName } from './icons.js'

export type LinkState = 'active' | 'paused' | 'hold' | 'admin' | 'removed' | 'deleted'

export interface LinkLike {
  status: string
  ownerDisabled?: boolean
  adminDisabled?: boolean
  safetyDisabled?: { notice: string }
  deletedAt?: string
}

interface Look {
  cls: string
  icon: IconName
  label: string
}

const LINK: Record<LinkState, Look> = {
  active: {
    cls: 'badge badge-sm gap-1 badge-success badge-soft',
    icon: 'circle-check',
    label: 'Active',
  },
  paused: { cls: 'badge badge-sm gap-1 badge-ghost', icon: 'pause', label: 'Paused' },
  hold: {
    cls: 'badge badge-sm gap-1 badge-error badge-soft tooltip',
    icon: 'shield-alert',
    label: 'Safety hold',
  },
  admin: {
    cls: 'badge badge-sm gap-1 badge-warning badge-soft',
    icon: 'lock',
    label: 'Disabled by admin',
  },
  removed: { cls: 'badge badge-sm gap-1 badge-ghost', icon: 'ban', label: 'Removed' },
  deleted: { cls: 'badge badge-sm gap-1 badge-ghost', icon: 'trash-2', label: 'Deleted' },
}

const INVITE: Record<string, Look> = {
  open: { cls: 'badge badge-sm gap-1 badge-info badge-soft', icon: 'mail', label: 'Waiting' },
  accepted: {
    cls: 'badge badge-sm gap-1 badge-success badge-soft',
    icon: 'user-check',
    label: 'Accepted',
  },
  expired: { cls: 'badge badge-sm gap-1 badge-ghost', icon: 'clock', label: 'Expired' },
  cancelled: { cls: 'badge badge-sm gap-1 badge-ghost', icon: 'clock', label: 'Expired' },
}

const VIA: Record<string, Look> = {
  invite: { cls: 'badge badge-sm gap-1 badge-ghost', icon: 'mail-plus', label: 'Invite' },
  request: { cls: 'badge badge-sm gap-1 badge-ghost', icon: 'inbox', label: 'Request' },
  admin: { cls: 'badge badge-sm gap-1 badge-ghost', icon: 'badge-check', label: 'Admin' },
  migration: { cls: 'badge badge-sm gap-1 badge-ghost', icon: 'archive', label: 'Migration' },
}

const ENTRY: Record<string, Look> = {
  preview: {
    cls: 'badge badge-sm gap-1 badge-warning badge-soft',
    icon: 'hourglass',
    label: 'Draft',
  },
  active: {
    cls: 'badge badge-sm gap-1 badge-success badge-soft',
    icon: 'shield-ban',
    label: 'Active',
  },
  removed: { cls: 'badge badge-sm gap-1 badge-ghost', icon: 'archive', label: 'Removed' },
}

const CATEGORY: Record<string, IconName> = {
  shortener: 'link-2',
  phishing: 'triangle-alert',
  malware: 'shield-alert',
  spam: 'mail',
  other: 'hash',
}

const GHOST = 'badge badge-sm gap-1 badge-ghost'

function render(look: Look, attrs: Record<string, string> = {}): HTMLElement {
  return h('span', { class: look.cls, ...attrs }, icon(look.icon), look.label)
}

function fallback(raw: string, iconName: IconName = 'hash'): HTMLElement {
  return h('span', { class: GHOST }, icon(iconName), raw)
}

export function linkState(link: LinkLike): LinkState {
  if (link.deletedAt) return 'deleted'
  if (link.safetyDisabled) return 'hold'
  if (link.adminDisabled) return 'admin'
  if (link.status === 'removed') return 'removed'
  if (link.ownerDisabled || link.status === 'disabled') return 'paused'
  return 'active'
}

export function linkBadge(link: LinkLike): HTMLElement {
  const state = linkState(link)
  if (state === 'hold') return render(LINK.hold, { 'data-tip': link.safetyDisabled?.notice ?? '' })
  return render(LINK[state])
}

export function inviteBadge(state: string): HTMLElement {
  const look = INVITE[state]
  return look ? render(look) : fallback(state)
}

export function viaBadge(via: string): HTMLElement {
  const look = VIA[via]
  return look ? render(look) : fallback(via)
}

export function entryStateBadge(state: string): HTMLElement {
  const look = ENTRY[state]
  return look ? render(look) : fallback(state)
}

export function categoryBadge(type: string): HTMLElement {
  const iconName = CATEGORY[type]
  if (!iconName) return fallback(type)
  return fallback(type.charAt(0).toUpperCase() + type.slice(1), iconName)
}
