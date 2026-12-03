import { api } from './api.js'
import { avatar, personLabel, type Person } from './avatar.js'
import { clear, h } from './dom.js'
import { errorText, type InviteView } from './format.js'
import type { ViewContext } from './view.js'

interface Member {
  googleSub: string
  email: string
  status: string
  joinedAt: string
  via: string
  invitedBy?: string
  invitesOff?: boolean
  extraInvites?: number
  name?: string
  picture?: string
}

interface DetailBody {
  member: Member
  inviter?: Person & { googleSub: string }
  invites: InviteView[]
  nextCursor: string | null
}

function memberLink(sub: string, text = sub): HTMLElement {
  return h('a', { href: `#/admin/members/${encodeURIComponent(sub)}` }, text)
}

function inviteRow(invite: InviteView): HTMLElement {
  return h(
    'tr',
    {},
    h('td', {}, invite.email ?? '—'),
    h('td', {}, invite.state),
    h('td', {}, invite.sentAt.slice(0, 10)),
    h('td', {}, invite.expiresAt.slice(0, 10)),
    h('td', {}, invite.acceptedBy ? memberLink(invite.acceptedBy) : '—'),
  )
}

function invitedBy(sub: string | undefined, inviter: DetailBody['inviter']): (Node | string)[] {
  if (sub === undefined) return ['—']
  if (inviter?.googleSub !== sub) return [memberLink(sub)]
  return [avatar(inviter, 'sm'), ' ', memberLink(sub, personLabel(inviter))]
}

export async function renderAdminMember(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { onSignedOut } = ctx
  const sub = ctx.route.name === 'adminMember' ? ctx.route.sub : ''
  clear(root)
  const alert = h('p', { role: 'alert' })
  const path = `/api/admin/members/${encodeURIComponent(sub)}`
  const head = h('div')
  const tbody = h('tbody')
  const more = h('button', { type: 'button' }, 'Load more') as HTMLButtonElement
  more.hidden = true
  let cursor: string | null = null
  let member: Member | undefined
  let inviter: DetailBody['inviter']

  async function act(
    button: HTMLButtonElement,
    method: string,
    url: string,
    body: unknown,
  ): Promise<void> {
    clear(alert)
    button.disabled = true
    const res = await api(url, { method, body })
    button.disabled = false
    if (res.status === 401) {
      onSignedOut()
      return
    }
    if (res.status >= 400 || res.status === 0) {
      alert.textContent = errorText(res.body)
      return
    }
    await reload()
  }

  function drawHead(m: Member): void {
    clear(head)
    const toggle = h(
      'button',
      { type: 'button' },
      m.invitesOff ? 'Invites on' : 'Invites off',
    ) as HTMLButtonElement
    toggle.addEventListener('click', () => {
      void act(toggle, 'PATCH', path, { invitesOff: !m.invitesOff })
    })
    const extra = h('input', {
      type: 'number',
      name: 'extraInvites',
      min: '0',
      required: '',
      value: String(m.extraInvites ?? 0),
    }) as HTMLInputElement
    const save = h('button', { type: 'submit' }, 'Save') as HTMLButtonElement
    const extraForm = h('form', {}, h('label', {}, 'Extra invites', extra), save)
    extraForm.addEventListener('submit', (event) => {
      event.preventDefault()
      void act(save, 'PATCH', path, { extraInvites: Number(extra.value) })
    })

    const reason = h('input', { type: 'text', name: 'reason' }) as HTMLInputElement
    let blockControls: HTMLElement
    if (m.status === 'blocked') {
      const unblock = h('button', { type: 'button' }, 'Unblock') as HTMLButtonElement
      unblock.addEventListener('click', () => {
        void act(unblock, 'POST', `${path}/unblock`, undefined)
      })
      blockControls = h('p', {}, unblock)
    } else {
      const block = h('button', { type: 'button' }, 'Block') as HTMLButtonElement
      block.addEventListener('click', () => {
        if (!confirm(`Block ${m.email}?`)) return
        void act(block, 'POST', `${path}/block`, reason.value ? { reason: reason.value } : {})
      })
      blockControls = h('p', {}, h('label', {}, 'Reason (optional)', reason), ' ', block)
    }
    const remove = h('button', { type: 'button' }, 'Delete account') as HTMLButtonElement
    remove.addEventListener('click', () => {
      if (!confirm(`Delete the account of ${m.email}?`)) return
      void act(remove, 'DELETE', path, undefined)
    })

    head.append(
      h('h1', {}, avatar(m, 'md'), ' ', m.email),
      ...(m.name === undefined ? [] : [h('p', {}, `Name: ${m.name}`)]),
      h('p', {}, `Google ID: ${m.googleSub}`),
      h('p', {}, `Status: ${m.status}`),
      h('p', {}, `Joined: ${m.joinedAt.slice(0, 10)}`),
      h('p', {}, `Via: ${m.via}`),
      h('p', {}, 'Invited by: ', ...invitedBy(m.invitedBy, inviter)),
      h('p', {}, toggle),
      extraForm,
      blockControls,
      h('p', {}, remove),
    )
  }

  async function load(): Promise<void> {
    more.disabled = true
    more.textContent = 'Loading…'
    clear(alert)
    const url = cursor === null ? path : `${path}?cursor=${encodeURIComponent(cursor)}`
    const res = await api(url)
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
    const body = res.body as DetailBody
    member = body.member
    inviter = body.inviter
    drawHead(member)
    for (const invite of body.invites) tbody.append(inviteRow(invite))
    cursor = body.nextCursor
    more.hidden = cursor === null
  }

  async function reload(): Promise<void> {
    clear(tbody)
    cursor = null
    await load()
  }

  more.addEventListener('click', () => {
    void load()
  })

  root.append(
    h('p', {}, h('a', { href: '#/admin/members' }, 'Back to members')),
    alert,
    head,
    h('h2', {}, 'Invites sent'),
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
  )
  await load()
}
