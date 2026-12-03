import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, linkStateLabel } from './format.js'
import type { Me } from './me.js'

interface LinkView {
  code: string
  status: string
  createdAt: string
  destination?: string
  safetyDisabled?: { notice: string }
  adminDisabled?: boolean
  ownerDisabled?: boolean
  deletedAt?: string
  restoreUntil?: string
}

interface ListBody {
  items: LinkView[]
  nextCursor: string | null
}

function row(link: LinkView): HTMLElement {
  return h(
    'tr',
    {},
    h('td', {}, h('a', { href: `#/links/${encodeURIComponent(link.code)}` }, link.code)),
    h('td', {}, link.destination ?? ''),
    h('td', {}, linkStateLabel(link)),
    h('td', {}, link.createdAt.slice(0, 10)),
    h('td', {}, h('a', { href: `#/links/${encodeURIComponent(link.code)}/stats` }, 'Stats')),
  )
}

export async function renderLinks(
  root: HTMLElement,
  me: Me,
  onSignedOut: () => void,
): Promise<void> {
  clear(root)
  const alert = h('p', { role: 'alert' })
  const tbody = h('tbody')
  const deletedBody = h('tbody')
  const more = h('button', { type: 'button' }, 'Load more') as HTMLButtonElement
  more.hidden = true
  let cursor: string | null = null

  function deletedRow(link: LinkView): HTMLElement {
    const restore = h('button', { type: 'button' }, 'Restore') as HTMLButtonElement
    restore.addEventListener('click', () => {
      void (async () => {
        clear(alert)
        restore.disabled = true
        const res = await api(`/api/links/${encodeURIComponent(link.code)}/restore`, {
          method: 'POST',
        })
        restore.disabled = false
        if (res.status === 401) {
          onSignedOut()
          return
        }
        if (res.status !== 200) {
          alert.textContent = errorText(res.status, res.body)
          return
        }
        reset()
        await load()
      })()
    })
    return h(
      'tr',
      {},
      h('td', {}, link.code),
      h('td', {}, link.destination ?? ''),
      h('td', {}, `Restore until ${(link.restoreUntil ?? '').slice(0, 10)}`),
      h('td', {}, restore),
    )
  }

  function reset(): void {
    clear(tbody)
    clear(deletedBody)
    cursor = null
  }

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
    for (const link of body.items) {
      if (link.deletedAt) deletedBody.append(deletedRow(link))
      else tbody.append(row(link))
    }
    cursor = body.nextCursor
    more.hidden = cursor === null
  }

  more.addEventListener('click', () => {
    void load()
  })

  root.append(
    h('h1', {}, 'Links'),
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
          h('th', {}, 'Destination'),
          h('th', {}, 'Status'),
          h('th', {}, 'Created'),
          h('th', {}, ''),
        ),
      ),
      tbody,
    ),
    h('h2', {}, 'Deleted'),
    h('table', {}, deletedBody),
    more,
  )
  await load()
}
