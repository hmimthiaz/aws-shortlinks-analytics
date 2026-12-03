import { api } from './api.js'
import { avatar } from './avatar.js'
import { clear, h } from './dom.js'
import { errorText } from './format.js'
import type { ViewContext } from './view.js'

interface RequestItem {
  googleSub: string
  email: string
  reason: string
  state: string
  createdAt: string
  expiresAt: string
  name?: string
  picture?: string
}

interface ListBody {
  items: RequestItem[]
  nextCursor: string | null
}

export async function renderAdminRequests(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { onSignedOut } = ctx
  const state = ctx.route.name === 'adminRequests' ? ctx.route.state : 'pending'
  clear(root)
  const alert = h('p', { role: 'alert' })
  const tbody = h('tbody')
  const more = h('button', { type: 'button' }, 'Load more') as HTMLButtonElement
  more.hidden = true
  let cursor: string | null = null

  function reset(): void {
    clear(tbody)
    cursor = null
  }

  function action(item: RequestItem, verb: 'approve' | 'reject', label: string): HTMLElement {
    const button = h('button', { type: 'button' }, label) as HTMLButtonElement
    button.addEventListener('click', () => {
      if (verb === 'reject' && !confirm(`Reject the request from ${item.email}?`)) return
      void (async () => {
        clear(alert)
        button.disabled = true
        const res = await api(`/api/admin/requests/${encodeURIComponent(item.googleSub)}/${verb}`, {
          method: 'POST',
          body: { createdAt: item.createdAt },
        })
        button.disabled = false
        if (res.status === 401) {
          onSignedOut()
          return
        }
        if (res.status !== 200) {
          alert.textContent = errorText(res.body)
          return
        }
        reset()
        await load()
      })()
    })
    return button
  }

  function row(item: RequestItem): HTMLElement {
    const cells = [
      h(
        'td',
        {},
        avatar(item, 'sm'),
        ' ',
        item.email,
        ...(item.name === undefined ? [] : [` ${item.name}`]),
      ),
      h('td', {}, item.googleSub),
      h('td', {}, item.reason),
      h('td', {}, item.createdAt.slice(0, 10)),
      h('td', {}, item.expiresAt.slice(0, 10)),
    ]
    if (state === 'pending') {
      cells.push(
        h('td', {}, action(item, 'approve', 'Approve'), ' ', action(item, 'reject', 'Reject')),
      )
    }
    return h('tr', {}, ...cells)
  }

  async function load(): Promise<void> {
    more.disabled = true
    more.textContent = 'Loading…'
    clear(alert)
    const params = new URLSearchParams({ state })
    if (cursor !== null) params.set('cursor', cursor)
    const res = await api(`/api/admin/requests?${params.toString()}`)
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
    for (const item of body.items) tbody.append(row(item))
    cursor = body.nextCursor
    more.hidden = cursor === null
  }

  more.addEventListener('click', () => {
    void load()
  })

  root.append(
    h('h1', {}, 'Requests'),
    h(
      'p',
      {},
      h('a', { href: '#/admin/requests' }, 'Pending'),
      ' ',
      h('a', { href: '#/admin/requests/rejected' }, 'Rejected'),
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
          h('th', {}, 'Google ID'),
          h('th', {}, 'Reason'),
          h('th', {}, 'Asked'),
          h('th', {}, 'Expires'),
          h('th', {}, ''),
        ),
      ),
      tbody,
    ),
    more,
  )
  await load()
}
