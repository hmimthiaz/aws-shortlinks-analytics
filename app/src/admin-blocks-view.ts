import { api } from './api.js'
import { avatar } from './avatar.js'
import { clear, h } from './dom.js'
import { errorText } from './format.js'
import type { ViewContext } from './view.js'

interface BlockItem {
  kind: 'sub' | 'email'
  googleSub?: string
  emailNorm?: string
  reason?: string
  createdAt: string
  name?: string
  picture?: string
}

interface ListBody {
  items: BlockItem[]
  nextCursor: string | null
}

export async function renderAdminBlocks(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { onSignedOut } = ctx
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

  function row(item: BlockItem): HTMLElement {
    const value = item.kind === 'email' ? item.emailNorm : item.googleSub
    const other = item.kind === 'email' ? item.googleSub : item.emailNorm
    const remove = h('button', { type: 'button' }, 'Remove block') as HTMLButtonElement
    remove.addEventListener('click', () => {
      if (!confirm(`Remove the block on ${value ?? ''}?`)) return
      void (async () => {
        clear(alert)
        remove.disabled = true
        const res = await api(`/api/admin/blocks/${item.kind}/${encodeURIComponent(value ?? '')}`, {
          method: 'DELETE',
        })
        remove.disabled = false
        if (res.status === 401) {
          onSignedOut()
          return
        }
        if (res.status >= 400 || res.status === 0) {
          alert.textContent = errorText(res.body)
          return
        }
        reset()
        await load()
      })()
    })
    return h(
      'tr',
      {},
      h('td', {}, item.kind === 'email' ? 'Email' : 'Google ID'),
      h(
        'td',
        {},
        ...(item.name === undefined && item.picture === undefined
          ? []
          : [avatar({ email: value ?? '', ...item }, 'sm'), ' ']),
        value ?? '',
        ...(item.name === undefined ? [] : [` ${item.name}`]),
      ),
      h('td', {}, other ?? ''),
      h('td', {}, item.reason ?? ''),
      h('td', {}, item.createdAt.slice(0, 10)),
      h('td', {}, remove),
    )
  }

  async function load(): Promise<void> {
    more.disabled = true
    more.textContent = 'Loading…'
    const path =
      cursor === null
        ? '/api/admin/blocks'
        : `/api/admin/blocks?cursor=${encodeURIComponent(cursor)}`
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
    for (const item of body.items) tbody.append(row(item))
    cursor = body.nextCursor
    more.hidden = cursor === null
  }

  const kind = h(
    'select',
    { name: 'kind' },
    h('option', { value: 'email' }, 'Email'),
    h('option', { value: 'googleSub' }, 'Google ID'),
  ) as HTMLSelectElement
  const value = h('input', { type: 'text', name: 'value', required: '' }) as HTMLInputElement
  const reason = h('input', { type: 'text', name: 'reason' }) as HTMLInputElement
  const submit = h('button', { type: 'submit' }, 'Block') as HTMLButtonElement
  const form = h(
    'form',
    {},
    h('label', {}, 'Type', kind),
    ' ',
    h('label', {}, 'Value', value),
    ' ',
    h('label', {}, 'Reason (optional)', reason),
    ' ',
    submit,
  )
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void (async () => {
      clear(alert)
      submit.disabled = true
      const body: Record<string, string> = { [kind.value]: value.value }
      if (reason.value) body.reason = reason.value
      const res = await api('/api/admin/blocks', { method: 'POST', body })
      submit.disabled = false
      if (res.status === 401) {
        onSignedOut()
        return
      }
      if (res.status !== 201) {
        alert.textContent = errorText(res.body)
        return
      }
      value.value = ''
      reason.value = ''
      reset()
      await load()
    })()
  })

  more.addEventListener('click', () => {
    void load()
  })

  root.append(
    h('h1', {}, 'Blocks'),
    alert,
    form,
    h(
      'table',
      {},
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', {}, 'Kind'),
          h('th', {}, 'Value'),
          h('th', {}, 'Other ID'),
          h('th', {}, 'Reason'),
          h('th', {}, 'Since'),
          h('th', {}, ''),
        ),
      ),
      tbody,
    ),
    more,
  )
  await load()
}
