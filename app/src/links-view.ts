import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, statusText } from './format.js'

interface LinkView {
  code: string
  status: string
  createdAt: string
  destination?: string
  safetyDisabled?: unknown
  adminDisabled?: boolean
  ownerDisabled?: boolean
}

interface ListBody {
  items: LinkView[]
  nextCursor: string | null
}

function row(link: LinkView): HTMLElement {
  const removed = link.status === 'removed'
  const tr = h(
    'tr',
    removed ? { class: 'removed' } : {},
    h('td', {}, h('a', { href: `#/links/${encodeURIComponent(link.code)}` }, link.code)),
    h('td', {}, link.destination ?? ''),
    h('td', {}, statusText(link)),
    h('td', {}, link.createdAt.slice(0, 10)),
    h('td', {}, h('a', { href: `#/links/${encodeURIComponent(link.code)}/stats` }, 'Stats')),
  )
  return tr
}

export async function renderLinks(root: HTMLElement, onSignedOut: () => void): Promise<void> {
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
    const path: string =
      cursor === null ? '/api/links' : `/api/links?cursor=${encodeURIComponent(cursor)}`
    const res = await api(path)
    more.disabled = false
    more.textContent = 'Load more'
    if (res.status === 401) {
      onSignedOut()
      return
    }
    if (res.status !== 200) {
      alert.textContent = errorText(res.status, res.body)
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
    h('h1', {}, 'Links'),
    h(
      'p',
      {},
      h('a', { href: '#/new' }, 'New link'),
      ' ',
      h('a', { href: '#/blocklist' }, 'Blocklist'),
    ),
    alert,
    h('p', {}, 'Links are listed in storage order, not by date.'),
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
