import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, isLocked, linkStateLabel, shortUrl } from './format.js'
import type { ViewContext } from './view.js'

interface LinkView {
  code: string
  status: string
  destination?: string
  safetyDisabled?: { notice: string }
  adminDisabled?: boolean
  ownerDisabled?: boolean
  deletedAt?: string
  restoreUntil?: string
  lastCheckedAt?: string
  redirectChain?: string[]
}

function linkOf(body: unknown): LinkView {
  return (body as { link: LinkView }).link
}

function pending(
  button: HTMLButtonElement,
  label: string,
  on: boolean,
  busyLabel = 'Saving…',
): void {
  button.disabled = on
  button.textContent = on ? busyLabel : label
}

export function renderNewLink(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  clear(root)
  const alert = h('p', { role: 'alert' })
  const destination = h('input', { type: 'url', name: 'destination', required: '' })
  const code = h('input', { type: 'text', name: 'code' }) as HTMLInputElement
  const submit = h('button', { type: 'submit' }, 'Create') as HTMLButtonElement
  const form = h(
    'form',
    {},
    h('label', {}, 'Destination', destination),
    ...(me.isAdmin ? [h('label', {}, 'Custom code (optional)', code)] : []),
    submit,
  )
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void (async () => {
      clear(alert)
      pending(submit, 'Create', true)
      const payload: { destination: string; code?: string } = {
        destination: (destination as HTMLInputElement).value,
      }
      if (me.isAdmin && code.value) payload.code = code.value
      const res = await api('/api/links', { method: 'POST', body: payload })
      pending(submit, 'Create', false)
      if (res.status === 401) {
        onSignedOut()
        return
      }
      if (res.status === 201) {
        if (root.isConnected) location.hash = `#/links/${encodeURIComponent(linkOf(res.body).code)}`
        return
      }
      alert.textContent = errorText(res.body)
    })()
  })
  root.append(
    h('h1', {}, 'New link'),
    h('p', {}, h('a', { href: '#/' }, 'Back to links')),
    alert,
    form,
  )
  return Promise.resolve()
}

export async function renderEditLink(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  const code = ctx.route.name === 'edit' ? ctx.route.code : ''
  clear(root)
  const alert = h('p', { role: 'alert' })
  const path = `/api/links/${encodeURIComponent(code)}`
  const res = await api(path)
  if (res.status === 401) {
    onSignedOut()
    return
  }
  root.append(h('h1', {}, code), h('p', {}, h('a', { href: '#/' }, 'Back to links')), alert)
  if (res.status !== 200) {
    alert.textContent = errorText(res.body)
    return
  }
  let link = linkOf(res.body)
  const view = h('div')
  root.append(view)

  async function mutate(
    button: HTMLButtonElement,
    label: string,
    method: string,
    body: unknown,
    after: (updated: LinkView) => void,
    busyLabel?: string,
  ): Promise<void> {
    clear(alert)
    pending(button, label, true, busyLabel)
    const result = await api(path, { method, body })
    pending(button, label, false)
    if (result.status === 401) {
      onSignedOut()
      return
    }
    if (result.status !== 200) {
      alert.textContent = errorText(result.body)
      return
    }
    after(linkOf(result.body))
  }

  function drawDeleted(): void {
    const restore = h('button', { type: 'button' }, 'Restore') as HTMLButtonElement
    restore.addEventListener('click', () => {
      void (async () => {
        clear(alert)
        pending(restore, 'Restore', true)
        const result = await api(`${path}/restore`, { method: 'POST' })
        pending(restore, 'Restore', false)
        if (result.status === 401) {
          onSignedOut()
          return
        }
        if (result.status !== 200) {
          alert.textContent = errorText(result.body)
          return
        }
        link = linkOf(result.body)
        draw()
      })()
    })
    view.append(
      h('p', {}, `Deleted. Restore until ${(link.restoreUntil ?? '').slice(0, 10)}.`),
      h('p', {}, restore),
    )
  }

  function draw(): void {
    clear(view)
    if (link.deletedAt) {
      drawDeleted()
      return
    }
    const hold = link.safetyDisabled
    if (me.isAdmin && hold) {
      const clearHold = h('button', { type: 'button' }, 'Clear safety hold') as HTMLButtonElement
      clearHold.addEventListener('click', () => {
        if (!confirm(`Clear the safety hold on ${link.code}?`)) return
        void mutate(clearHold, 'Clear safety hold', 'PATCH', { clearSafety: true }, (updated) => {
          link = updated
          draw()
        })
      })
      view.append(h('p', {}, hold.notice), h('p', {}, clearHold))
    }
    if (isLocked(link) && !me.isAdmin) {
      view.append(
        h('p', {}, linkStateLabel(link)),
        h('p', {}, `Contact ${me.contactEmail} if you think this is a mistake.`),
      )
      return
    }
    view.append(
      h('p', {}, `Short URL: ${shortUrl(link.code, location.hostname)}`),
      h('p', {}, `Status: ${linkStateLabel(link)}`),
    )
    if (link.lastCheckedAt) view.append(h('p', {}, `Last checked: ${link.lastCheckedAt}`))
    if (link.redirectChain && link.redirectChain.length > 1) {
      view.append(h('p', {}, `Redirects: ${link.redirectChain.join(' → ')}`))
    }
    if (link.status === 'removed') {
      view.append(h('p', {}, `Destination: ${link.destination ?? ''}`))
      return
    }
    const destination = h('input', {
      type: 'url',
      name: 'destination',
      required: '',
      value: link.destination ?? '',
    }) as HTMLInputElement
    const save = h('button', { type: 'submit' }, 'Save') as HTMLButtonElement
    const form = h('form', {}, h('label', {}, 'Destination', destination), save)
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      void mutate(
        save,
        'Save',
        'PATCH',
        { destination: destination.value },
        (updated) => {
          link = updated
          draw()
        },
        'Checking…',
      )
    })
    const toggleLabel = link.status === 'disabled' ? 'Enable' : 'Disable'
    const toggle = h('button', { type: 'button' }, toggleLabel) as HTMLButtonElement
    toggle.addEventListener('click', () => {
      void mutate(
        toggle,
        toggleLabel,
        'PATCH',
        { disabled: link.status !== 'disabled' },
        (updated) => {
          link = updated
          draw()
        },
      )
    })
    const remove = h('button', { type: 'button' }, 'Delete') as HTMLButtonElement
    remove.addEventListener('click', () => {
      if (!confirm(`Delete ${link.code}? You can restore it from the Deleted section for a while.`))
        return
      void mutate(remove, 'Delete', 'DELETE', undefined, () => {
        if (root.isConnected) location.hash = '#/'
      })
    })
    view.append(
      form,
      h('p', {}, 'Changes reach visitors within 60 seconds.'),
      h('p', {}, toggle, ' ', remove),
      h('p', {}, h('a', { href: `#/links/${encodeURIComponent(link.code)}/stats` }, 'Stats')),
    )
  }
  draw()
}
