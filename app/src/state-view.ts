import { api } from './api.js'
import { h } from './dom.js'
import { errorText } from './format.js'
import type { Me } from './me.js'

const TITLE = 'text-xl font-semibold'

function date(iso: string | undefined): string {
  return iso ? iso.slice(0, 10) : ''
}

function requestForm(me: Me, reboot: () => void): HTMLElement {
  const alert = h('p', { role: 'alert', class: 'text-error text-sm' })
  const area = h('textarea', {
    id: 'request-reason',
    maxlength: String(me.requestReasonMaxChars),
    required: '',
    class: 'textarea w-full',
  }) as HTMLTextAreaElement
  const counter = h('p', { class: 'label' }, `0 / ${me.requestReasonMaxChars}`)
  const button = h(
    'button',
    { type: 'submit', class: 'btn btn-primary' },
    'Ask to join',
  ) as HTMLButtonElement
  const form = h(
    'form',
    { class: 'fieldset' },
    h('label', { for: 'request-reason', class: 'fieldset-legend' }, 'Why do you want to join?'),
    area,
    counter,
    button,
    alert,
  )
  area.addEventListener('input', () => {
    counter.textContent = `${area.value.length} / ${me.requestReasonMaxChars}`
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void (async () => {
      alert.textContent = ''
      button.disabled = true
      const res = await api('/api/requests', { method: 'POST', body: { reason: area.value } })
      if (res.status === 201) {
        reboot()
        return
      }
      button.disabled = false
      alert.textContent = errorText(res.body)
    })()
  })
  return form
}

function restoreButton(reboot: () => void): HTMLElement[] {
  const alert = h('p', { role: 'alert', class: 'text-error text-sm' })
  const button = h(
    'button',
    { type: 'button', class: 'btn btn-primary' },
    'Restore my account',
  ) as HTMLButtonElement
  button.addEventListener('click', () => {
    void (async () => {
      alert.textContent = ''
      button.disabled = true
      const res = await api('/api/account/restore', { method: 'POST' })
      if (res.status === 200) {
        reboot()
        return
      }
      button.disabled = false
      alert.textContent = errorText(res.body)
    })()
  })
  return [button, alert]
}

export function renderState(view: HTMLElement, me: Me, reboot: () => void): void {
  const nodes: HTMLElement[] = []
  switch (me.state) {
    case 'stranger':
      nodes.push(h('h1', { class: TITLE }, `${me.domain} is invite only`))
      if (me.adminSetup) {
        nodes.push(
          h(
            'p',
            {},
            `Your Google account ID is ${me.googleSub}: add it to deploy.json as adminGoogleSub and deploy again.`,
          ),
        )
      }
      if (me.requestsOpen) {
        nodes.push(
          h('p', {}, 'Ask a member to invite you, or ask to join here.'),
          requestForm(me, reboot),
        )
      } else {
        nodes.push(h('p', {}, 'Requests are not open yet.'))
      }
      break
    case 'pending':
      nodes.push(
        h('h1', { class: TITLE }, 'Request sent'),
        h('p', {}, 'Your request is waiting for approval.'),
      )
      break
    case 'rejected':
      nodes.push(
        h('h1', { class: TITLE }, 'Not approved'),
        h('p', {}, `You can ask again after ${date(me.retryAfter)}.`),
      )
      break
    case 'blocked':
      nodes.push(
        h('h1', { class: TITLE }, 'Your account is blocked'),
        me.contactForm
          ? h(
              'p',
              {},
              'Contact us through ',
              h('a', { href: `https://${me.domain}/contact`, class: 'link' }, 'the contact form'),
              '.',
            )
          : h(
              'p',
              {},
              'Contact ',
              h('a', { href: `mailto:${me.contactEmail}`, class: 'link' }, me.contactEmail),
            ),
      )
      break
    case 'deleted':
      nodes.push(h('h1', { class: TITLE }, 'Your account is deleted'))
      if (me.restoreUntil && Date.parse(me.restoreUntil) > Date.now()) {
        nodes.push(
          h('p', {}, `You can restore it until ${date(me.restoreUntil)}.`),
          ...restoreButton(reboot),
        )
      } else {
        nodes.push(h('p', {}, 'It can no longer be restored.'))
      }
      break
    case 'member':
      break
  }
  view.append(...nodes)
}
