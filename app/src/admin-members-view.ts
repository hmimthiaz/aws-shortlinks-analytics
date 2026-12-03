import { api } from './api.js'
import { avatar } from './avatar.js'
import { clear, h } from './dom.js'
import { errorText } from './format.js'
import type { ViewContext } from './view.js'

interface MemberItem {
  googleSub: string
  email: string
  status: string
  joinedAt: string
  via: string
  invitedBy?: string
  name?: string
  picture?: string
}

interface ListBody {
  items: MemberItem[]
  nextCursor: string | null
}

function memberLink(sub: string, text: string): HTMLElement {
  return h('a', { href: `#/admin/members/${encodeURIComponent(sub)}` }, text)
}

function row(member: MemberItem): HTMLElement {
  return h(
    'tr',
    {},
    h(
      'td',
      {},
      avatar(member, 'sm'),
      ' ',
      memberLink(member.googleSub, member.email),
      ...(member.name === undefined ? [] : [` ${member.name}`]),
    ),
    h('td', {}, member.joinedAt.slice(0, 10)),
    h('td', {}, member.via),
    h('td', {}, member.invitedBy ? memberLink(member.invitedBy, member.invitedBy) : '—'),
  )
}

export async function renderAdminMembers(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { onSignedOut } = ctx
  const status = ctx.route.name === 'adminMembers' ? ctx.route.status : 'active'
  clear(root)
  const alert = h('p', { role: 'alert' })
  const tbody = h('tbody')
  const more = h('button', { type: 'button' }, 'Load more') as HTMLButtonElement
  more.hidden = true
  let cursor: string | null = null

  async function load(): Promise<void> {
    more.disabled = true
    more.textContent = 'Loading…'
    clear(alert)
    const params = new URLSearchParams({ status })
    if (cursor !== null) params.set('cursor', cursor)
    const res = await api(`/api/admin/members?${params.toString()}`)
    more.disabled = false
    more.textContent = 'Load more'
    if (res.status === 401) {
      onSignedOut()
      return
    }
    if (res.status !== 200) {
      alert.textContent = errorText(res.body)
      return
    }
    const body = res.body as ListBody
    for (const member of body.items) tbody.append(row(member))
    cursor = body.nextCursor
    more.hidden = cursor === null
  }

  more.addEventListener('click', () => {
    void load()
  })

  root.append(
    h('h1', {}, 'Members'),
    h(
      'p',
      {},
      h('a', { href: '#/admin/members/status/active' }, 'Active'),
      ' ',
      h('a', { href: '#/admin/members/status/blocked' }, 'Blocked'),
      ' ',
      h('a', { href: '#/admin/members/status/deleted' }, 'Deleted'),
    ),
    alert,
    h(
      'table',
      {},
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', {}, 'Email'),
          h('th', {}, 'Joined'),
          h('th', {}, 'Via'),
          h('th', {}, 'Invited by'),
        ),
      ),
      tbody,
    ),
    more,
  )
  await load()
}
