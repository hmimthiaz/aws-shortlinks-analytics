import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, shortUrl, statusText } from './format.js'

interface LinkView {
  code: string
  status: string
  destination?: string
  safetyDisabled?: { notice?: string }
  adminDisabled?: boolean
  ownerDisabled?: boolean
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

export function renderNewLink(root: HTMLElement, onSignedOut: () => void): Promise<void> {
  clear(root)
  const alert = h('p', { role: 'alert' })
  const destination = h('input', { type: 'url', name: 'destination', required: '' })
  const code = h('input', { type: 'text', name: 'code' }) as HTMLInputElement
  const submit = h('button', { type: 'submit' }, 'Create') as HTMLButtonElement
  const form = h(
    'form',
    {},
    h('label', {}, 'Destination', destination),
    h('label', {}, 'Custom code (optional)', code),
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
      if (code.value) payload.code = code.value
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
      alert.textContent = errorText(res.status, res.body)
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

export async function renderEditLink(
  root: HTMLElement,
  onSignedOut: () => void,
  code: string,
): Promise<void> {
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
    alert.textContent = errorText(res.status, res.body)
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
      alert.textContent = errorText(result.status, result.body)
      return
    }
    after(linkOf(result.body))
  }

  function draw(): void {
    clear(view)
    view.append(
      h('p', {}, `Short URL: ${shortUrl(link.code, location.hostname)}`),
      h('p', {}, `Status: ${statusText(link)}`),
    )
    if (link.safetyDisabled?.notice) {
      view.append(h('p', {}, `Notice: ${link.safetyDisabled.notice}`))
    }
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
      if (!confirm(`Delete ${link.code}? The code can never be used again.`)) return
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
