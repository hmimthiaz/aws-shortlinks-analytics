import { api } from './api.js'
import { h } from './dom.js'
import { errorText, longDate } from './format.js'
import type { Me } from './me.js'
import type { Headline } from './shell.js'

function canRestore(me: Me): boolean {
  return me.restoreUntil !== undefined && Date.parse(me.restoreUntil) > Date.now()
}

function startOfDay(at: Date): Date {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate())
}

// Dates are in the browser's zone. A new request is allowed from this instant, so show the
// first whole day on or after it.
function retryDay(iso: string): string {
  const at = new Date(iso)
  const day = startOfDay(at)
  if (day < at) day.setDate(day.getDate() + 1)
  return longDate(day)
}

// Restoring stops at this instant, so show the last whole day before it.
function lastRestoreDay(iso: string): string {
  const day = startOfDay(new Date(iso))
  day.setDate(day.getDate() - 1)
  return longDate(day)
}

export function stateHeadline(me: Me): { headline: Headline; calm: boolean } {
  switch (me.state) {
    case 'pending':
      return { headline: { ink: 'Request sent.', sunset: 'Sit tight.' }, calm: false }
    case 'rejected':
      return { headline: { ink: 'Not this time.' }, calm: true }
    case 'blocked':
      return { headline: { ink: 'Your account is blocked.' }, calm: true }
    case 'deleted':
      return canRestore(me)
        ? { headline: { ink: 'Changed your mind?', sunset: "It's not too late." }, calm: false }
        : { headline: { ink: 'This account is closed.' }, calm: true }
    default:
      if (me.adminSetup)
        return { headline: { ink: 'One last', sunset: 'setup step.' }, calm: false }
      return me.requestsOpen
        ? { headline: { ink: 'Almost there.', sunset: 'Tell us about you.' }, calm: false }
        : { headline: { ink: 'Members only,', sunset: 'for now.' }, calm: false }
  }
}

function lead(...text: (string | HTMLElement)[]): HTMLElement {
  return h('p', { class: 'lead' }, ...text)
}

function backLink(me: Me): HTMLElement {
  return h(
    'a',
    { href: `https://${me.domain}/`, class: 'btn btn-outline w-full' },
    `Back to ${me.domain}`,
  )
}

function steps(): HTMLElement {
  const step = (mark: string, label: string, now = false): HTMLElement =>
    h(
      'span',
      { class: now ? 'step step-now' : 'step' },
      h('span', { class: 'step-mark', 'aria-hidden': 'true' }, mark),
      label,
    )
  const line = (): HTMLElement => h('span', { class: 'step-line', 'aria-hidden': 'true' })
  return h(
    'div',
    { class: 'steps-row' },
    step('✓', 'Signed in'),
    line(),
    step('✓', 'Asked to join'),
    line(),
    step('3', 'Admin review', true),
  )
}

function code(text: string): HTMLElement {
  return h('code', {}, text)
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
    { class: 'fieldset request-form' },
    h('label', { for: 'request-reason', class: 'fieldset-legend' }, 'Why do you want to join?'),
    h(
      'p',
      { class: 'text-xs text-base-content/60 -mt-1' },
      "A line or two is plenty: who you are and what you'll link to.",
    ),
    area,
    h('div', { class: 'flex items-center justify-between gap-2' }, counter, button),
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
    { type: 'button', class: 'btn btn-primary w-full' },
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

export function renderState(
  view: HTMLElement,
  me: Me,
  reboot: () => void,
  inviteFailure?: string,
): void {
  const nodes: HTMLElement[] = []
  if (inviteFailure) {
    nodes.push(
      h(
        'div',
        { role: 'alert', class: 'alert alert-warning alert-soft w-full text-left block' },
        h('b', {}, "That invite didn't work."),
        ` ${inviteFailure}`,
      ),
    )
  }
  switch (me.state) {
    case 'stranger':
      if (me.adminSetup) {
        nodes.push(
          h(
            'div',
            { class: 'setup-note' },
            `Your Google account ID is `,
            code(me.googleSub),
            '. Add it to ',
            code('deploy.json'),
            ' as ',
            code('adminGoogleSub'),
            ' and deploy again.',
          ),
        )
      }
      if (me.requestsOpen) {
        if (inviteFailure)
          nodes.push(
            lead('Ask the person who invited you to send a new one, or ask to join below.'),
          )
        else if (!me.adminSetup)
          nodes.push(
            lead(
              `${me.domain} is members only. Ask a member for an invite, or send the admin a short note below.`,
            ),
          )
        nodes.push(requestForm(me, reboot))
      } else if (!me.adminSetup) {
        nodes.push(
          lead(
            `${me.domain} isn't taking new requests right now. If you know a member, ask them to invite you.`,
          ),
          backLink(me),
        )
      }
      break
    case 'pending':
      nodes.push(
        steps(),
        lead(
          "A real person reads every request, so it can take a little while. Come back any time: once you're approved, this page takes you straight in.",
        ),
      )
      break
    case 'rejected':
      nodes.push(
        lead(
          `Your request wasn't approved. You're welcome to ask again from ${me.retryAfter ? retryDay(me.retryAfter) : 'later'}.`,
        ),
        backLink(me),
      )
      break
    case 'blocked':
      nodes.push(
        lead(
          `You can't use ${me.domain} right now. If you think this is a mistake, let us know and we'll take a look.`,
        ),
        h(
          'a',
          {
            href: me.contactForm ? `https://${me.domain}/contact` : `mailto:${me.contactEmail}`,
            class: 'btn btn-primary w-full',
          },
          'Contact us',
        ),
      )
      break
    case 'deleted':
      if (canRestore(me) && me.restoreUntil) {
        nodes.push(
          lead(
            `Your account is deleted, but you can bring it back until ${lastRestoreDay(me.restoreUntil)}. Restore it and your links work again.`,
          ),
          ...restoreButton(reboot),
        )
      } else {
        nodes.push(lead("It was deleted and can't be restored."), backLink(me))
      }
      break
    case 'member':
      break
  }
  view.append(...nodes)
}
