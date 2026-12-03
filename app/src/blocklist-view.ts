import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText } from './format.js'
import type { ViewContext } from './view.js'

interface Entry {
  entryId: string
  kind: string
  value: string
  type: string
  reason: string
  addedBy: string
  createdAt: string
  state: 'preview' | 'active' | 'removed'
  previewCount?: number
  privateSuffix?: boolean
  sweptAt?: string
  disabledCount?: number
  removedAt?: string
}

const POLL_MS = 2000
const MAX_POLLS = 30

function stateText(entry: Entry): string {
  if (entry.state === 'preview') {
    if (entry.previewCount === undefined) return 'Counting matching links…'
    const suffix = entry.privateSuffix ? ' (shared platform suffix)' : ''
    return `Draft: ${entry.previewCount} link(s) would be disabled${suffix}`
  }
  if (entry.state === 'active') {
    if (!entry.sweptAt) return 'Active: disabling links…'
    return `Active: disabled ${entry.disabledCount ?? 0} link(s)`
  }
  return `Removed ${(entry.removedAt ?? '').slice(0, 10)}`
}

function option(value: string): HTMLElement {
  return h('option', { value }, value)
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function renderBlocklist(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { onSignedOut } = ctx
  clear(root)
  const alert = h('p', { role: 'alert' })
  const info = h('p')
  const tables = h('div')

  async function fetchItems(): Promise<Entry[] | undefined> {
    const res = await api('/api/admin/blocklist')
    if (res.status === 401) {
      onSignedOut()
      return undefined
    }
    if (res.status !== 200) {
      alert.textContent = errorText(res.body)
      return undefined
    }
    return (res.body as { items: Entry[] }).items
  }

  async function act(
    button: HTMLButtonElement,
    path: string,
    method: string,
    done: (status: number) => void,
  ): Promise<void> {
    clear(alert)
    button.disabled = true
    const res = await api(path, { method })
    button.disabled = false
    if (res.status === 401) {
      onSignedOut()
      return
    }
    if (res.status !== 200 && res.status !== 202) {
      alert.textContent = errorText(res.body)
      return
    }
    done(res.status)
  }

  function actions(entry: Entry): HTMLElement {
    const cell = h('td')
    const base = `/api/admin/blocklist/${encodeURIComponent(entry.entryId)}`
    if (entry.state === 'preview') {
      const confirmButton = h('button', { type: 'button' }, 'Confirm') as HTMLButtonElement
      if (entry.previewCount === undefined) confirmButton.disabled = true
      confirmButton.addEventListener('click', () => {
        void act(confirmButton, `${base}/confirm`, 'POST', () => void reload())
      })
      const del = h('button', { type: 'button' }, 'Delete') as HTMLButtonElement
      del.addEventListener('click', () => {
        void act(del, base, 'DELETE', () => void reload())
      })
      cell.append(confirmButton, ' ', del)
    } else if (entry.state === 'active') {
      const remove = h('button', { type: 'button' }, 'Remove') as HTMLButtonElement
      remove.addEventListener('click', () => {
        if (
          !confirm('Remove this entry? Links it disabled stay disabled until you re-enable them.')
        ) {
          return
        }
        void act(remove, base, 'DELETE', () => void reload())
      })
      cell.append(remove)
    } else {
      const reenable = h(
        'button',
        { type: 'button' },
        `Re-enable the ${entry.disabledCount ?? 0} link(s) it disabled`,
      ) as HTMLButtonElement
      reenable.addEventListener('click', () => {
        void act(reenable, `${base}/reenable`, 'POST', (status) => {
          if (status === 202) {
            info.textContent =
              'Re-enabling in the background. Links work again within about 2 minutes.'
          }
        })
      })
      cell.append(reenable)
    }
    return cell
  }

  function table(title: string, entries: Entry[]): HTMLElement[] {
    const heading = h('h2', {}, title)
    if (entries.length === 0) return [heading, h('p', {}, 'None.')]
    const tbody = h('tbody')
    for (const entry of entries) {
      tbody.append(
        h(
          'tr',
          {},
          h('td', {}, entry.kind),
          h('td', {}, entry.value),
          h('td', {}, entry.type),
          h('td', {}, entry.reason),
          h('td', {}, `${entry.createdAt.slice(0, 10)} ${entry.addedBy}`),
          h('td', {}, stateText(entry)),
          actions(entry),
        ),
      )
    }
    return [
      heading,
      h(
        'table',
        {},
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            ...['Kind', 'Value', 'Type', 'Reason', 'Added', 'State', ''].map((t) => h('th', {}, t)),
          ),
        ),
        tbody,
      ),
    ]
  }

  function draw(items: Entry[]): void {
    clear(tables)
    tables.append(
      ...table(
        'Active',
        items.filter((e) => e.state === 'active'),
      ),
      ...table(
        'Drafts',
        items.filter((e) => e.state === 'preview'),
      ),
      ...table(
        'Removed',
        items.filter((e) => e.state === 'removed'),
      ),
    )
  }

  async function reload(): Promise<Entry[] | undefined> {
    const items = await fetchItems()
    if (items && root.isConnected) draw(items)
    return items
  }

  async function pollPreview(entryId: string): Promise<void> {
    for (let i = 0; i < MAX_POLLS; i++) {
      await wait(POLL_MS)
      if (!root.isConnected) return
      const items = await reload()
      if (!items) return
      const entry = items.find((e) => e.entryId === entryId)
      if (!entry || entry.previewCount !== undefined) return
    }
    info.textContent = 'Still counting. Reload later.'
  }

  const kind = h('select', { name: 'kind' }, option('domain'), option('address'))
  const value = h('input', { type: 'text', name: 'value', required: '' }) as HTMLInputElement
  const type = h(
    'select',
    { name: 'type' },
    ...['shortener', 'phishing', 'malware', 'spam', 'other'].map(option),
  )
  const reason = h('input', { type: 'text', name: 'reason', maxlength: '500' }) as HTMLInputElement
  const submit = h('button', { type: 'submit' }, 'Add') as HTMLButtonElement
  const suffixBox = h('input', {
    type: 'checkbox',
    name: 'confirmPrivateSuffix',
  }) as HTMLInputElement
  const suffixRow = h('label', {}, suffixBox, 'Block every site under this suffix')
  suffixRow.hidden = true
  const form = h(
    'form',
    {},
    h('label', {}, 'Kind', kind),
    h('label', {}, 'Value', value),
    h('label', {}, 'Type', type),
    h('label', {}, 'Reason', reason),
    suffixRow,
    submit,
  )
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void (async () => {
      clear(alert)
      clear(info)
      submit.disabled = true
      const payload: Record<string, unknown> = {
        kind: (kind as HTMLSelectElement).value,
        value: value.value,
        type: (type as HTMLSelectElement).value,
        reason: reason.value,
      }
      if (suffixBox.checked) payload.confirmPrivateSuffix = true
      const res = await api('/api/admin/blocklist', { method: 'POST', body: payload })
      submit.disabled = false
      if (res.status === 401) {
        onSignedOut()
        return
      }
      if (
        res.status === 409 &&
        (res.body as { error?: string })?.error === 'confirm_private_suffix'
      ) {
        suffixRow.hidden = false
        alert.textContent = errorText(res.body)
        return
      }
      if (res.status !== 200 && res.status !== 201) {
        alert.textContent = errorText(res.body)
        return
      }
      const entry = (res.body as { entry: Entry }).entry
      suffixRow.hidden = true
      suffixBox.checked = false
      value.value = ''
      await reload()
      await pollPreview(entry.entryId)
    })()
  })

  root.append(
    h('h1', {}, 'Blocklist'),
    h('p', {}, h('a', { href: '#/' }, 'Back to links')),
    alert,
    info,
    form,
    tables,
  )
  await reload()
}
