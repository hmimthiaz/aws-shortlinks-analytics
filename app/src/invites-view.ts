import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, invitesSummary } from './format.js'
import type { Me } from './me.js'

interface InviteView {
  inviteId: string
  email?: string
  state: string
  sentAt: string
  expiresAt: string
  acceptedBy?: string
}

interface InvitesBody {
  items: InviteView[]
  nextCursor: string | null
  invites: { pending: number; available: number } | null
  invitesOpen: boolean
}

function date(iso: string): string {
  return iso.slice(0, 10)
}

function row(invite: InviteView): HTMLElement {
  return h(
    'tr',
    {},
    h('td', {}, invite.email ?? '—'),
    h('td', {}, invite.state),
    h('td', {}, date(invite.sentAt)),
    h('td', {}, date(invite.expiresAt)),
    h('td', {}, invite.acceptedBy ?? ''),
  )
}

export async function renderInvites(
  root: HTMLElement,
  me: Me,
  onSignedOut: () => void,
): Promise<void> {
  clear(root)
  const alert = h('p', { role: 'alert' })
  const summary = h('p')
  const formSlot = h('div')
  const tbody = h('tbody')
  const more = h('button', { type: 'button' }, 'Load more') as HTMLButtonElement
  more.hidden = true
  let cursor: string | null = null

  function reset(): void {
    clear(tbody)
    cursor = null
  }

  function drawForm(open: boolean): void {
    clear(formSlot)
    if (!open) {
      formSlot.append(h('p', {}, 'Invites are switched off.'))
      return
    }
    const email = h('input', {
      type: 'email',
      name: 'email',
      id: 'invite-email',
      required: '',
    }) as HTMLInputElement
    const send = h('button', { type: 'submit' }, 'Send invite') as HTMLButtonElement
    const form = h(
      'form',
      {},
      h('label', { for: 'invite-email' }, "Friend's email"),
      email,
      h('p', {}, 'Must be a Google account (Gmail or Google Workspace)'),
      send,
    )
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      void (async () => {
        clear(alert)
        send.disabled = true
        const res = await api('/api/invites', { method: 'POST', body: { email: email.value } })
        send.disabled = false
        if (res.status === 401) {
          onSignedOut()
          return
        }
        if (res.status !== 201) {
          alert.textContent = errorText(res.status, res.body)
          return
        }
        email.value = ''
        reset()
        await load()
      })()
    })
    formSlot.append(form)
  }

  async function load(): Promise<void> {
    more.disabled = true
    clear(alert)
    const path: string =
      cursor === null ? '/api/invites' : `/api/invites?cursor=${encodeURIComponent(cursor)}`
    const res = await api(path)
    more.disabled = false
    if (res.status === 401) {
      onSignedOut()
      return
    }
    if (res.status !== 200) {
      alert.textContent = errorText(res.status, res.body)
      return
    }
    const body = res.body as InvitesBody
    if (cursor === null) {
      summary.textContent = me.isAdmin
        ? 'Your invites have no limit.'
        : body.invites
          ? invitesSummary(body.invites)
          : ''
      drawForm(body.invitesOpen)
    }
    for (const invite of body.items) tbody.append(row(invite))
    cursor = body.nextCursor
    more.hidden = cursor === null
  }

  more.addEventListener('click', () => {
    void load()
  })

  root.append(
    h('h1', {}, 'Invites'),
    summary,
    alert,
    formSlot,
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
          h('th', {}, 'State'),
          h('th', {}, 'Sent'),
          h('th', {}, 'Expires'),
          h('th', {}, 'Accepted by'),
        ),
      ),
      tbody,
    ),
    more,
    h('p', {}, "Invites can't be cancelled; they expire after a few days."),
  )
  await load()
}
