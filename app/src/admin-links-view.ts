import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, linkStateLabel } from './format.js'
import type { ViewContext } from './view.js'

interface AdminLink {
  code: string
  ownerId: string
  status: string
  createdAt: string
  destination?: string
  safetyDisabled?: { notice: string }
  adminDisabled?: boolean
  ownerDisabled?: boolean
  deletedAt?: string
}

interface ListBody {
  items: AdminLink[]
  nextCursor: string | null
}

function row(link: AdminLink): HTMLElement {
  const code = encodeURIComponent(link.code)
  return h(
    'tr',
    {},
    h('td', {}, h('a', { href: `#/links/${code}` }, link.code)),
    h('td', {}, link.ownerId),
    h('td', {}, link.destination ?? ''),
    h('td', {}, linkStateLabel(link)),
    h('td', {}, link.createdAt.slice(0, 10)),
    h('td', {}, h('a', { href: `#/links/${code}/stats` }, 'Stats')),
  )
}

export async function renderAdminLinks(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { onSignedOut } = ctx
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
    const path =
      cursor === null ? '/api/admin/links' : `/api/admin/links?cursor=${encodeURIComponent(cursor)}`
    const res = await api(path)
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
    for (const link of body.items) tbody.append(row(link))
    cursor = body.nextCursor
    more.hidden = cursor === null
  }

  more.addEventListener('click', () => {
    void load()
  })

  root.append(
    h('h1', {}, 'All links'),
    h('p', {}, 'Listed in storage order.'),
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
          h('th', {}, 'Code'),
          h('th', {}, 'Owner'),
          h('th', {}, 'Destination'),
          h('th', {}, 'Status'),
          h('th', {}, 'Created'),
          h('th', {}, ''),
        ),
      ),
      tbody,
    ),
    more,
  )
  await load()
}
