import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, formatDate, type InviteView } from './format.js'
import { inviteBadge } from './ui/badges.js'
import { busy } from './ui/busy.js'
import { applyServerError, field, formAlert } from './ui/field.js'
import { icon } from './ui/icons.js'
import { pageHeader, statTiles } from './ui/page.js'
import { emptyState, row } from './ui/rows.js'
import { emailError } from './ui/rules.js'
import { toast } from './ui/toast.js'
import type { ViewContext } from './view.js'

interface InvitesBody {
  items: InviteView[]
  nextCursor: string | null
  invites: { pending: number; available: number } | null
  invitesOpen: boolean
}

const CARD = 'card bg-base-100 border border-base-300 overflow-hidden'

function inviteRow(invite: InviteView, timeZone: string): HTMLElement {
  const expiry =
    invite.state === 'open'
      ? `expires ${formatDate(invite.expiresAt, timeZone)}`
      : invite.state === 'expired' && `expired ${formatDate(invite.expiresAt, timeZone)}`
  return row({
    title: [
      h('span', { class: 'font-medium truncate' }, invite.email ?? '—'),
      inviteBadge(invite.state),
    ],
    meta: [
      `Sent ${formatDate(invite.sentAt, timeZone)}`,
      expiry,
      invite.acceptedBy && `joined as ${invite.acceptedBy}`,
    ],
  })
}

export async function renderInvites(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  const { timeZone, openInvitesPerMember, inviteExpiryDays } = me.settings
  clear(root)

  const quotaSlot = h('div')
  const formSlot = h('div')
  const listSlot = h('div')
  const alert = formAlert()
  const more = h(
    'button',
    { type: 'button', class: 'btn btn-sm btn-block mt-3 hidden' },
    'Load more',
  ) as HTMLButtonElement
  const list = h('ul')
  let cursor: string | null = null
  let shown = 0
  let formDrawn = false

  function drawQuota(invites: InvitesBody['invites']): void {
    clear(quotaSlot)
    if (me.isAdmin) {
      quotaSlot.append(
        h(
          'div',
          { role: 'alert', class: 'alert alert-soft mb-6' },
          icon('infinity'),
          h('span', {}, 'As admin, your invites have no limit.'),
        ),
      )
      return
    }
    if (!invites) return
    quotaSlot.append(
      h(
        'div',
        { class: 'mb-6' },
        statTiles(
          [
            {
              label: 'Available',
              value: String(invites.available),
              desc: `of ${openInvitesPerMember} open invites`,
            },
            {
              label: 'Waiting for reply',
              value: String(invites.pending),
              desc: 'A slot frees up when an invite is accepted or expires',
            },
          ],
          'grid grid-cols-2 gap-3',
        ),
      ),
    )
  }

  function drawOff(): void {
    clear(formSlot)
    formSlot.append(
      h(
        'div',
        { role: 'alert', class: 'alert alert-info alert-soft mb-6' },
        icon('info'),
        h('span', {}, 'Invites are switched off.'),
      ),
    )
  }

  function drawForm(): void {
    clear(formSlot)
    const input = h('input', {
      type: 'email',
      class: 'grow',
      placeholder: 'friend@gmail.com',
      autocomplete: 'off',
    }) as HTMLInputElement
    const emailField = field({
      id: 'invite-email',
      label: 'Their email',
      help: `Must be a Google account (Gmail or Google Workspace). The invite expires after ${inviteExpiryDays} days.`,
      control: input,
      validate: emailError,
    })
    const wrap = h('label', { class: 'input w-full' }, icon('mail', 'opacity-50'))
    emailField.root.replaceChild(wrap, input)
    wrap.append(input)
    const send = h(
      'button',
      { type: 'submit', class: 'btn btn-primary btn-sm sm:mt-8' },
      icon('send'),
      'Send invite',
    ) as HTMLButtonElement
    const form = h(
      'form',
      { class: 'card bg-base-100 border border-base-300 mb-6', novalidate: '' },
      h(
        'div',
        { class: 'card-body gap-2' },
        h('h2', { class: 'font-semibold' }, 'Invite someone'),
        alert.el,
        h(
          'div',
          { class: 'flex flex-col sm:flex-row gap-2 sm:items-start' },
          h('div', { class: 'flex-1' }, emailField.root),
          send,
        ),
      ),
    )
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      alert.clear()
      if (!emailField.check()) {
        input.focus()
        return
      }
      void (async () => {
        const restore = busy(send, 'Sending…')
        const sent = input.value.trim()
        const res = await api('/api/invites', { method: 'POST', body: { email: sent } })
        restore()
        if (res.status === 401) {
          onSignedOut()
          return
        }
        if (res.status === 201) {
          toast(`Invite sent to ${sent}`, 'success')
          input.value = ''
          emailField.clearError()
          await load(true)
          return
        }
        const body = res.body as { error?: string }
        if (res.status === 403 && body.error === 'invites_off') {
          drawOff()
          return
        }
        const handled = applyServerError(res.body, {
          already_member: { field: emailField, text: 'This person is already a member.' },
          cannot_invite: { field: emailField, text: "We can't invite this address." },
          no_invites_left: { field: emailField, text: errorText(res.body) },
          daily_limit: { field: emailField, text: errorText(res.body) },
          invalid_request: { field: emailField, text: 'Enter a valid email address.' },
        })
        if (!handled) alert.show(errorText(res.body))
      })()
    })
    formSlot.append(form)
  }

  async function load(first: boolean): Promise<void> {
    more.disabled = true
    const path =
      first || cursor === null
        ? '/api/invites'
        : `/api/invites?cursor=${encodeURIComponent(cursor)}`
    const res = await api(path)
    more.disabled = false
    if (res.status === 401) {
      onSignedOut()
      return
    }
    if (res.status !== 200) {
      toast(errorText(res.body), 'error')
      return
    }
    const body = res.body as InvitesBody
    if (first) {
      clear(list)
      shown = 0
      drawQuota(body.invites)
      if (!body.invitesOpen) {
        drawOff()
        formDrawn = false
      } else if (!formDrawn) {
        drawForm()
        formDrawn = true
      }
    }
    for (const invite of body.items) list.append(inviteRow(invite, timeZone))
    shown += body.items.length
    cursor = body.nextCursor
    more.classList.toggle('hidden', cursor === null)
    clear(listSlot)
    listSlot.append(
      shown === 0
        ? h(
            'div',
            { class: CARD },
            emptyState(
              'mail-plus',
              'No invites sent yet',
              'Invites you send appear here with their status.',
            ),
          )
        : h(
            'div',
            { class: CARD },
            list,
            h(
              'div',
              {
                class:
                  'border-t border-base-300 px-4 py-3 flex items-center justify-between text-xs text-base-content/60',
              },
              h(
                'span',
                { class: 'flex items-center gap-1' },
                icon('info'),
                `Invites can’t be cancelled; they expire after ${inviteExpiryDays} days.`,
              ),
            ),
          ),
      more,
    )
  }

  more.addEventListener('click', () => {
    void load(false)
  })

  root.append(
    pageHeader({
      title: 'Invites',
      description: `${me.domain} is invite only. Invite people you know; they sign in with Google to join.`,
    }),
    quotaSlot,
    formSlot,
    h('h2', { class: 'font-semibold mb-3' }, 'Sent invites'),
    listSlot,
  )
  await load(true)
}
