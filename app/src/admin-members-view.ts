import { ownerOf } from './admin-links-view.js'
import { avatar } from './avatar.js'
import { clear, h } from './dom.js'
import { formatDate } from './format.js'
import { icon } from './ui/icons.js'
import { mountList } from './ui/list.js'
import { pageHeader } from './ui/page.js'
import { emptyState, row } from './ui/rows.js'
import type { ViewContext } from './view.js'
import { memberSettings } from './me.js'

interface MemberItem {
  googleSub: string
  email: string
  joinedAt: string
  via: string
  invitedBy?: string
  inviter?: { email: string; name?: string }
  name?: string
  picture?: string
}

const VIA_TEXT: Record<string, string> = {
  request: 'joined by request',
  admin: 'admin',
  migration: 'migrated',
}

function joinedVia(member: MemberItem): Node | string | undefined {
  if (member.via !== 'invite') return VIA_TEXT[member.via]
  const inviter = ownerOf({ ownerId: member.invitedBy, owner: member.inviter })
  if (!inviter) return 'invited'
  return h(
    'span',
    {},
    'invited by ',
    h('a', { class: 'link link-hover', href: inviter.href }, inviter.label),
  )
}

export function renderAdminMembers(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const status = ctx.route.name === 'adminMembers' ? ctx.route.status : 'active'
  const { timeZone } = memberSettings(ctx.me)
  clear(root)
  root.append(
    pageHeader({ title: 'Members', description: 'Everyone who can sign in and create links.' }),
  )
  const listRoot = h('div')
  root.append(listRoot)
  mountList<MemberItem>(listRoot, {
    endpoint: '/api/admin/members',
    baseParams: { status },
    tabs: [
      { href: '#/admin/members', label: 'Active', countKey: 'active', active: status === 'active' },
      {
        href: '#/admin/members/status/blocked',
        label: 'Blocked',
        countKey: 'blocked',
        active: status === 'blocked',
      },
      {
        href: '#/admin/members/status/deleted',
        label: 'Deleted',
        countKey: 'deleted',
        active: status === 'deleted',
      },
    ],
    searchPlaceholder: 'Search email, name or Google ID',
    filter: {
      param: 'via',
      label: 'Joined any way',
      options: [
        ['', 'Joined any way'],
        ['invite', 'By invite'],
        ['request', 'By request'],
        ['admin', 'Admin'],
        ['migration', 'Migrated'],
      ],
    },
    noun: ['member', 'members'],
    renderRow: (item) => {
      const href = `#/admin/members/${encodeURIComponent(item.googleSub)}`
      return row({
        lead: avatar(item, 'sm'),
        title: [
          h('a', { class: 'font-medium link link-hover truncate', href }, item.name ?? item.email),
        ],
        meta: [
          item.name ? item.email : undefined,
          `Joined ${formatDate(item.joinedAt, timeZone)}`,
          joinedVia(item),
        ],
        side: h(
          'a',
          { class: 'btn btn-ghost btn-xs btn-square', href, 'aria-label': `Open ${item.email}` },
          icon('chevron-right'),
        ),
      })
    },
    empty: () =>
      emptyState(
        'users',
        `No ${status} members`,
        status === 'active'
          ? 'Approve a request or send an invite to add members.'
          : `Members who are ${status} appear here.`,
      ),
    onSignedOut: ctx.onSignedOut,
  })
  return Promise.resolve()
}
