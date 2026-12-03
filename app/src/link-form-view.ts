import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, isLocked, linkStateLabel, shortUrl } from './format.js'
import { busy } from './ui/busy.js'
import { applyServerError, checkAll, field, formAlert, type Field } from './ui/field.js'
import { icon, type IconName } from './ui/icons.js'
import { pageHeader } from './ui/page.js'
import { codeError, destinationError } from './ui/rules.js'
import { toast } from './ui/toast.js'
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

function wrapControl(f: Field, wrapper: HTMLElement): void {
  f.root.replaceChild(wrapper, f.control)
  wrapper.append(f.control)
}

function nextCard(ctx: ViewContext): HTMLElement {
  const { maxRedirectHops, recheckIntervalDays } = ctx.me.settings
  const item = (name: IconName, text: string): HTMLElement =>
    h('li', { class: 'flex gap-2' }, icon(name, 'mt-0.5'), h('span', {}, text))
  return h(
    'div',
    { class: 'card bg-base-100 border border-base-300' },
    h(
      'div',
      { class: 'card-body gap-3' },
      h(
        'h3',
        { class: 'font-semibold flex items-center gap-2' },
        icon('shield-check'),
        'What happens next',
      ),
      h(
        'ul',
        { class: 'space-y-3 text-base-content/70' },
        item(
          'scan-search',
          `We check the destination with Google Web Risk and follow its redirects (up to ${maxRedirectHops}).`,
        ),
        item('zap', 'The link works within seconds of being created.'),
        item(
          'refresh-cw',
          `Destinations are re-checked every ${recheckIntervalDays} days. Unsafe ones are paused automatically.`,
        ),
      ),
    ),
  )
}

function quotaCard(ctx: ViewContext): HTMLElement {
  const used = ctx.me.linksToday ?? 0
  const limit = ctx.me.settings.linksPerUserPerDay
  return h(
    'div',
    { class: 'card bg-base-100 border border-base-300' },
    h(
      'div',
      { class: 'card-body gap-2' },
      h(
        'div',
        { class: 'flex justify-between text-xs' },
        h('span', { class: 'text-base-content/60' }, 'Links created today'),
        h('span', { class: 'font-medium' }, `${used} of ${limit}`),
      ),
      h('progress', { class: 'progress w-full', value: String(used), max: String(limit) }),
      h(
        'p',
        { class: 'text-xs text-base-content/50' },
        `The daily limit resets at midnight, ${ctx.me.settings.timeZone} time.`,
      ),
    ),
  )
}

export function renderNewLink(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  clear(root)

  const destInput = h('input', {
    type: 'url',
    placeholder: 'https://example.com/a/very/long/page',
    autocomplete: 'off',
  }) as HTMLInputElement
  const destination = field({
    id: 'dest',
    label: 'Destination',
    help: 'The full address people land on, starting with https://',
    control: destInput,
    validate: (v) => destinationError(v, me.domain),
  })
  wrapControl(destination, h('label', { class: 'input w-full' }, icon('globe', 'opacity-50')))

  const codeInput = h('input', {
    class: 'mono',
    placeholder: 'my-event',
    autocomplete: 'off',
  }) as HTMLInputElement
  const code = field({
    id: 'code',
    label: 'Custom code',
    optional: true,
    help: 'Leave blank for a random 7-character code. 3–50 lowercase letters or digits; - or _ between them.',
    control: codeInput,
    validate: codeError,
  })
  wrapControl(
    code,
    h(
      'label',
      { class: 'input w-full' },
      h('span', { class: 'text-base-content/50 mono' }, `${me.domain}/`),
    ),
  )

  const previewCode = h('span', { class: 'text-base-content/40' }, 'a random code')
  const preview = h('div', { class: 'mono font-medium text-base' }, `${me.domain}/`, previewCode)
  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.toLowerCase()
    previewCode.textContent = codeInput.value || 'a random code'
    previewCode.setAttribute('class', codeInput.value ? '' : 'text-base-content/40')
  })

  const alert = formAlert()
  const fields = me.isAdmin ? [destination, code] : [destination]
  const submit = h(
    'button',
    { type: 'submit', class: 'btn btn-primary btn-sm' },
    icon('sparkles'),
    'Create link',
  ) as HTMLButtonElement

  const form = h(
    'form',
    { class: 'card bg-base-100 border border-base-300 lg:col-span-2 min-w-0', novalidate: '' },
    h(
      'div',
      { class: 'card-body gap-2' },
      destination.root,
      ...(me.isAdmin ? [code.root] : []),
      h(
        'div',
        { class: 'bg-base-200 rounded-box p-4 mt-2' },
        h('div', { class: 'text-xs text-base-content/60 mb-1' }, 'Your short link'),
        preview,
      ),
      alert.el,
      h(
        'div',
        { class: 'card-actions justify-end mt-2' },
        h('a', { href: '#/', class: 'btn btn-ghost btn-sm' }, 'Cancel'),
        submit,
      ),
    ),
  )

  function showAlert(res: { status: number; body: unknown }): void {
    const body = res.body as { error?: string; message?: string }
    alert.show(errorText(res.body))
    if (body.error !== 'link_refused') return
    alert.el.replaceChildren(
      icon('shield-alert'),
      h(
        'div',
        {},
        h('div', { class: 'font-medium' }, 'We can’t shorten this address'),
        h('div', { class: 'text-xs' }, errorText(res.body)),
      ),
    )
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    alert.clear()
    if (!checkAll(fields)) return
    void (async () => {
      const restore = busy(submit, 'Checking destination…')
      const payload: { destination: string; code?: string } = { destination: destInput.value }
      if (me.isAdmin && codeInput.value) payload.code = codeInput.value
      const res = await api('/api/links', { method: 'POST', body: payload })
      restore()
      if (res.status === 401) {
        onSignedOut()
        return
      }
      if (res.status === 201) {
        if (root.isConnected) {
          toast('Link created', 'success')
          location.hash = `#/links/${encodeURIComponent(linkOf(res.body).code)}`
        }
        return
      }
      const mapped = applyServerError(res.body, {
        invalid_destination: { field: destination },
        invalid_code: { field: code },
        code_taken: {
          field: code,
          text: 'That code is taken. Codes are never reused, even after deletion.',
        },
      })
      if (mapped) {
        const target =
          (res.body as { error: string }).error === 'invalid_destination' ? destination : code
        target.control.focus()
        return
      }
      showAlert(res)
    })()
  })

  root.append(
    pageHeader({
      title: 'New link',
      description: 'Paste a long address and get a short one to share.',
      back: { href: '#/', label: 'My links' },
    }),
    h(
      'div',
      { class: 'grid lg:grid-cols-3 gap-6' },
      form,
      h(
        'div',
        { class: 'space-y-4 min-w-0' },
        nextCard(ctx),
        ...(me.isAdmin ? [] : [quotaCard(ctx)]),
      ),
    ),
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
