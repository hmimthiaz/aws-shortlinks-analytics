import { api } from './api.js'
import { avatar, personLabel, type Person } from './avatar.js'
import { clear, h } from './dom.js'
import { errorText, formatDate, type InviteView } from './format.js'
import { busy } from './ui/busy.js'
import type { LinkLike } from './ui/badges.js'
import { confirmDialog } from './ui/confirm.js'
import { openDialog } from './ui/dialog.js'
import { checkAll, field, formAlert } from './ui/field.js'
import { icon, type IconName } from './ui/icons.js'
import { mountList } from './ui/list.js'
import { statTiles } from './ui/page.js'
import { openQrDialog } from './ui/qr.js'
import {
  emptyCard,
  emptyState,
  inviteRow,
  linkRow,
  memberHref,
  rowMenu,
  shortId,
} from './ui/rows.js'
import { extraInvitesError, shortReasonError } from './ui/rules.js'
import { toast } from './ui/toast.js'
import type { ViewContext } from './view.js'
import { memberSettings } from './me.js'
import { appRow, type ConnectedApp } from './account-view.js'

export interface Activity {
  links: number
  links7d: number
  linksToday: number
  flaggedLinks: number
  invitesSent: number
  invites7d: number
  invitesWaiting: number
  invitesAccepted: number
}

interface Member extends Person {
  googleSub: string
  status: string
  joinedAt: string
  via: string
  invitedBy?: string
  invitesOff?: string
  extraInvites?: number
}

interface Detail {
  member: Member
  inviter?: Person & { googleSub: string }
  activity: Activity
}

interface MemberLink extends LinkLike {
  code: string
  createdAt: string
  destination?: string
  clicks?: number
}

const NEAR_LIMIT = 0.8
const CARD = 'card bg-base-100 border border-base-300'

const STATUS: Record<string, { cls: string; icon: IconName; label: string }> = {
  active: {
    cls: 'badge badge-sm gap-1 badge-success badge-soft',
    icon: 'circle-check',
    label: 'Active',
  },
  blocked: {
    cls: 'badge badge-sm gap-1 badge-warning badge-soft',
    icon: 'user-x',
    label: 'Blocked',
  },
  deleted: {
    cls: 'badge badge-sm gap-1 badge-neutral badge-soft',
    icon: 'trash-2',
    label: 'Deleted',
  },
}

export function unusualActivity(a: Activity, linksPerDay: number): boolean {
  return a.flaggedLinks > 0 || a.linksToday >= NEAR_LIMIT * linksPerDay
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast('Copied')
  } catch {
    toast("Couldn't copy. Select the text instead.", 'error')
  }
}

// Without a name the email is already the title.
export function showEmailLine(person: Person): boolean {
  return person.name !== undefined
}

function emailLine(person: Person): HTMLElement[] {
  return showEmailLine(person)
    ? [h('div', { class: 'text-base-content/70 truncate' }, person.email)]
    : []
}

function statusBadge(status: string): HTMLElement {
  const look = STATUS[status]
  if (!look) return h('span', { class: 'badge badge-sm badge-ghost' }, status)
  return h('span', { class: look.cls }, icon(look.icon), look.label)
}

function metaItem(iconName: IconName, ...children: (Node | string)[]): HTMLElement {
  return h('span', { class: 'inline-flex items-center gap-1 min-w-0' }, icon(iconName), ...children)
}

function originItem(m: Member, inviter: Detail['inviter']): HTMLElement | undefined {
  if (inviter)
    return metaItem(
      'mail',
      'Invited by',
      h(
        'a',
        {
          class: 'link link-hover inline-flex items-center gap-1 min-w-0',
          href: memberHref(inviter.googleSub),
        },
        avatar(inviter, 'sm'),
        h('span', { class: 'truncate' }, personLabel(inviter)),
      ),
    )
  if (m.invitedBy)
    return metaItem(
      'mail',
      'Invited by',
      h(
        'a',
        { class: 'link link-hover mono', href: memberHref(m.invitedBy) },
        shortId(m.invitedBy),
      ),
    )
  if (m.via === 'request') return metaItem('mail', 'Joined by request')
  return undefined
}

function idItem(sub: string): HTMLElement {
  const copy = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-xs btn-square -my-1',
      'aria-label': 'Copy Google ID',
    },
    icon('copy'),
  )
  copy.addEventListener('click', () => void copyText(sub))
  return metaItem(
    'hash',
    h('span', { class: 'mono', title: `Google ID ${sub}` }, shortId(sub)),
    copy,
  )
}

function tabBar(
  base: string,
  tab: 'links' | 'invites' | 'apps',
  a: Activity,
  showApps: boolean,
): HTMLElement {
  const tabs: [string, string, number | undefined, boolean][] = [
    [base, 'Links', a.links, tab === 'links'],
    [`${base}/invites`, 'Invites sent', a.invitesSent, tab === 'invites'],
  ]
  if (showApps) tabs.push([`${base}/apps`, 'Connected apps', undefined, tab === 'apps'])
  return h(
    'div',
    { role: 'tablist', class: 'tabs tabs-box mb-4' },
    ...tabs.map(([href, label, count, active]) =>
      h(
        'a',
        {
          role: 'tab',
          href,
          class: active ? 'tab tab-active gap-2' : 'tab gap-2',
          'aria-selected': String(active),
        },
        label,
        count === undefined
          ? ''
          : h(
              'span',
              { class: active ? 'badge badge-xs badge-primary' : 'badge badge-xs badge-ghost' },
              String(count),
            ),
      ),
    ),
  )
}

function weekCount(n: number, unusual: boolean): Node | string {
  return unusual ? h('b', { class: 'text-warning' }, String(n)) : String(n)
}

function activityTiles(a: Activity, linksPerDay: number): HTMLElement {
  const nearLimit = a.linksToday >= NEAR_LIMIT * linksPerDay
  const unusual = unusualActivity(a, linksPerDay)
  return statTiles(
    [
      {
        label: 'Links',
        value: String(a.links),
        desc: h('span', {}, weekCount(a.links7d, unusual), ' in the last 7 days'),
      },
      {
        label: 'Created today',
        value: `${a.linksToday} / ${linksPerDay}`,
        desc: nearLimit ? 'Daily limit almost reached' : undefined,
        tone: nearLimit ? 'warning' : undefined,
      },
      {
        label: 'Invites sent',
        value: String(a.invitesSent),
        desc: h(
          'span',
          {},
          `${a.invitesAccepted} joined · `,
          weekCount(a.invites7d, unusual),
          ` in 7 days · ${a.invitesWaiting} waiting`,
        ),
      },
      {
        label: 'Flagged links',
        value: String(a.flaggedLinks),
        desc: 'Safety hold or disabled by admin',
        tone: a.flaggedLinks > 0 ? 'error' : undefined,
      },
    ],
    'grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6',
  )
}

function activityAlert(a: Activity): HTMLElement {
  return h(
    'div',
    { role: 'alert', class: 'alert alert-warning alert-soft mb-4' },
    icon('activity'),
    h(
      'div',
      {},
      h('div', { class: 'font-medium' }, 'Unusual activity'),
      h(
        'div',
        { class: 'text-xs' },
        `${a.links7d} links and ${a.invites7d} invites in the last 7 days, and ${a.flaggedLinks} links flagged. Review their links, then switch off invites or block them if needed.`,
      ),
    ),
  )
}

function cancelButton(): HTMLElement {
  return h('button', { type: 'button', class: 'btn btn-sm btn-ghost', 'data-cancel': '' }, 'Cancel')
}

export async function renderAdminMember(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  const { domain } = me
  const settings = memberSettings(me)
  const sub = ctx.route.name === 'adminMember' ? ctx.route.sub : ''
  const tab = ctx.route.name === 'adminMember' ? ctx.route.tab : 'links'
  const base = memberHref(sub)
  const path = `/api/admin/members/${encodeURIComponent(sub)}`
  const back = h(
    'a',
    {
      class: 'link link-hover text-base-content/60 inline-flex items-center gap-1 mb-3',
      href: '#/admin/members',
    },
    icon('arrow-left'),
    'Members',
  )
  const top = h('div', {}, h('div', { class: 'skeleton h-40 w-full mb-6' }))
  const listRoot = h('div')
  clear(root)
  root.append(back, top, listRoot)

  async function refresh(): Promise<boolean> {
    const res = await api(path)
    if (!root.isConnected) return false
    if (res.status === 401) {
      onSignedOut()
      return false
    }
    if (res.status === 404) {
      const action = h(
        'a',
        { class: 'btn btn-sm', href: '#/admin/members' },
        icon('arrow-left'),
        'Members',
      )
      top.replaceChildren(
        emptyCard('user-x', 'Member not found', 'Check the link, or find them in Members.', action),
      )
      return false
    }
    if (res.status !== 200) {
      top.replaceChildren(loadError())
      return false
    }
    draw(res.body as Detail)
    return true
  }

  function loadError(): HTMLElement {
    const retry = h('button', { type: 'button', class: 'btn btn-sm' }, icon('rotate-cw'), 'Retry')
    retry.addEventListener('click', () => void start())
    return h(
      'div',
      { role: 'alert', class: 'alert alert-error alert-soft mb-4' },
      icon('circle-alert'),
      h(
        'div',
        {},
        h('div', { class: 'font-medium' }, "Couldn't load this member"),
        h('div', { class: 'text-xs' }, 'Temporarily unavailable. Try again in a minute.'),
      ),
      retry,
    )
  }

  function draw(d: Detail): void {
    const children: Node[] = [headerCard(d)]
    if (unusualActivity(d.activity, settings.linksPerUserPerDay))
      children.push(activityAlert(d.activity))
    children.push(
      activityTiles(d.activity, settings.linksPerUserPerDay),
      tabBar(base, tab, d.activity, me.mcp !== undefined),
    )
    top.replaceChildren(...children)
  }

  function headerCard(d: Detail): HTMLElement {
    const m = d.member
    const meta = h(
      'div',
      { class: 'flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs text-base-content/60' },
      metaItem('calendar', `Joined ${formatDate(m.joinedAt, settings.timeZone)}`),
    )
    const origin = originItem(m, d.inviter)
    if (origin) meta.append(origin)
    meta.append(idItem(m.googleSub))

    return h(
      'div',
      { class: `${CARD} mb-6` },
      h(
        'div',
        { class: 'card-body p-4 sm:p-6 gap-0' },
        h(
          'div',
          { class: 'flex items-start gap-3 sm:gap-4' },
          h('div', { class: 'shrink-0 self-start' }, avatar(m, 'md')),
          h(
            'div',
            { class: 'min-w-0 flex-1' },
            h(
              'div',
              { class: 'flex flex-wrap items-center gap-x-2 gap-y-1' },
              h('h1', { class: 'page-title break-all' }, personLabel(m)),
              statusBadge(m.status),
            ),
            ...emailLine(m),
            meta,
          ),
        ),
        actionRow(m),
      ),
    )
  }

  function actionRow(m: Member): HTMLElement {
    const invitesOn = m.invitesOff === undefined
    const invites = h(
      'button',
      { type: 'button', class: 'btn btn-sm btn-outline border-base-300' },
      h('span', {
        class: invitesOn
          ? 'w-2 h-2 rounded-full bg-success'
          : 'w-2 h-2 rounded-full bg-base-content/30',
      }),
      invitesOn ? 'Invites on' : 'Invites off',
    )
    invites.addEventListener('click', () => openInvitesDialog(m))
    const bar = h(
      'div',
      { class: 'flex flex-wrap gap-2 mt-4 pt-4 border-t border-base-300' },
      invites,
    )

    if (m.status === 'blocked') {
      const unblock = h(
        'button',
        {
          type: 'button',
          class: 'btn btn-sm btn-outline border-base-300',
          'aria-label': 'Unblock',
        },
        icon('user-check'),
        h('span', { class: 'hidden sm:inline' }, 'Unblock'),
      ) as HTMLButtonElement
      unblock.addEventListener('click', () => void runUnblock(unblock))
      bar.append(unblock)
    } else {
      const block = h(
        'button',
        { type: 'button', class: 'btn btn-sm btn-warning btn-outline', 'aria-label': 'Block' },
        icon('user-x'),
        h('span', { class: 'hidden sm:inline' }, 'Block'),
      )
      block.addEventListener('click', () => openBlockDialog(m))
      bar.append(block)
    }

    if (m.status !== 'deleted') {
      const remove = h(
        'button',
        { type: 'button', class: 'text-error' },
        icon('trash-2'),
        'Delete account',
      )
      remove.addEventListener('click', () => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        openDeleteDialog(m)
      })
      bar.append(
        h(
          'div',
          { class: 'dropdown dropdown-end' },
          h(
            'div',
            {
              tabindex: '0',
              role: 'button',
              class: 'btn btn-sm btn-ghost btn-square',
              'aria-label': 'More actions',
            },
            icon('ellipsis'),
          ),
          h(
            'ul',
            {
              tabindex: '0',
              class:
                'dropdown-content menu bg-base-100 border border-base-300 rounded-box w-48 shadow-lg z-10',
            },
            h('li', {}, remove),
          ),
        ),
      )
    }
    return bar
  }

  function openInvitesDialog(m: Member): void {
    const wasOn = m.invitesOff === undefined
    const wasExtra = m.extraInvites ?? 0
    const toggle = h('input', {
      type: 'checkbox',
      class: 'toggle toggle-sm toggle-success',
    }) as HTMLInputElement
    toggle.checked = wasOn
    const extraInput = h('input', {
      type: 'number',
      min: '0',
      max: '100',
      inputmode: 'numeric',
      class: 'input w-full',
    }) as HTMLInputElement
    extraInput.value = String(wasExtra)
    const extra = field({
      id: 'member-extra-invites',
      label: 'Extra invites',
      help: `On top of the standard ${settings.openInvitesPerMember} open invites. 0 for none.`,
      control: extraInput,
      validate: extraInvitesError,
    })
    const alert = formAlert()
    const cancel = cancelButton()
    const save = h(
      'button',
      { type: 'submit', class: 'btn btn-sm btn-primary' },
      icon('save'),
      'Save',
    ) as HTMLButtonElement
    const form = h(
      'form',
      { class: 'mt-3 space-y-3', novalidate: '' },
      h(
        'label',
        { class: 'flex items-start justify-between gap-4 cursor-pointer' },
        h(
          'span',
          {},
          h('span', { class: 'font-medium block' }, 'Can send invites'),
          h(
            'span',
            { class: 'text-xs text-base-content/60' },
            'Turn off to stop new invites. Open ones still expire normally.',
          ),
        ),
        toggle,
      ),
      extra.root,
      alert.el,
      h('div', { class: 'modal-action' }, cancel, save),
    )
    const handle = openDialog([
      h('h3', { class: 'font-semibold text-base' }, `Invites for ${m.email}`),
      form,
    ])
    cancel.addEventListener('click', () => handle.close())
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      alert.clear()
      if (!checkAll([extra])) return
      const body: { invitesOff?: boolean; extraInvites?: number } = {}
      if (toggle.checked !== wasOn) body.invitesOff = !toggle.checked
      const extraValue = Number(extraInput.value.trim())
      if (extraValue !== wasExtra) body.extraInvites = extraValue
      if (Object.keys(body).length === 0) {
        handle.close()
        return
      }
      void (async () => {
        const restore = busy(save, 'Saving…')
        const res = await api(path, { method: 'PATCH', body })
        if (res.status === 401) {
          handle.close()
          onSignedOut()
          return
        }
        if (res.status !== 200) {
          restore()
          alert.show(errorText(res.body))
          return
        }
        handle.close()
        toast('Invite settings saved', 'success')
        await refresh()
      })()
    })
  }

  function openBlockDialog(m: Member): void {
    const reasonInput = h('input', {
      type: 'text',
      maxlength: '500',
      placeholder: 'e.g. Created phishing links',
      class: 'input w-full',
    }) as HTMLInputElement
    const reason = field({
      id: 'member-block-reason',
      label: 'Reason',
      optional: true,
      help: 'Only admins see this.',
      control: reasonInput,
      validate: (value) => shortReasonError(value, false),
    })
    const alert = formAlert()
    const cancel = cancelButton()
    const submit = h(
      'button',
      { type: 'submit', class: 'btn btn-sm btn-warning' },
      'Block member',
    ) as HTMLButtonElement
    const form = h(
      'form',
      { class: 'mt-3 space-y-3', novalidate: '' },
      reason.root,
      alert.el,
      h('div', { class: 'modal-action' }, cancel, submit),
    )
    const handle = openDialog([
      h(
        'h3',
        { class: 'font-semibold text-base flex items-center gap-2' },
        icon('user-x'),
        `Block ${m.email}?`,
      ),
      h(
        'p',
        { class: 'text-base-content/70 mt-1' },
        'They’re signed out, can’t sign back in or ask to join, and all their links stop working. You can unblock them later.',
      ),
      form,
    ])
    cancel.addEventListener('click', () => handle.close())
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      alert.clear()
      if (!checkAll([reason])) return
      const text = reasonInput.value.trim()
      void (async () => {
        const restore = busy(submit, 'Blocking…')
        const res = await api(`${path}/block`, {
          method: 'POST',
          body: text ? { reason: text } : {},
        })
        if (res.status === 401) {
          handle.close()
          onSignedOut()
          return
        }
        if (res.status !== 200) {
          restore()
          alert.show(errorText(res.body))
          return
        }
        handle.close()
        toast('Member blocked. They now show under Blocked.', 'success')
        await refresh()
      })()
    })
  }

  function openDeleteDialog(m: Member): void {
    confirmDialog({
      title: `Delete ${m.email}?`,
      body: "Their links stop working and open invites close. They can't restore the account themselves.",
      confirmLabel: 'Delete account',
      typeToConfirm: m.email,
      onConfirm: async () => {
        const res = await api(path, { method: 'DELETE' })
        if (res.status === 401) {
          onSignedOut()
          return undefined
        }
        if (res.status !== 200) return errorText(res.body)
        toast('Account deleted', 'success')
        void refresh()
        return undefined
      },
    })
  }

  async function runUnblock(button: HTMLButtonElement): Promise<void> {
    const restore = busy(button, 'Unblocking…')
    const res = await api(`${path}/unblock`, { method: 'POST' })
    if (res.status === 401) {
      onSignedOut()
      return
    }
    if (res.status !== 200) {
      restore()
      toast(errorText(res.body), 'error')
      return
    }
    toast('Member unblocked', 'success')
    await refresh()
  }

  function mountLinks(): void {
    mountList<MemberLink>(listRoot, {
      endpoint: `${path}/links`,
      searchPlaceholder: 'Search code or destination',
      filter: {
        param: 'status',
        label: 'All statuses',
        options: [
          ['active', 'Active'],
          ['paused', 'Paused'],
          ['hold', 'Safety hold'],
          ['admin', 'Disabled by admin'],
          ['removed', 'Removed'],
        ],
      },
      noun: ['link', 'links'],
      renderRow: (item) => {
        const code = encodeURIComponent(item.code)
        return linkRow(item, {
          domain,
          timeZone: settings.timeZone,
          menu: rowMenu([
            { label: 'Edit', icon: 'pencil', href: `#/links/${code}` },
            { label: 'Stats', icon: 'chart-column', href: `#/links/${code}/stats` },
            {
              label: 'Copy short URL',
              icon: 'copy',
              onSelect: () => void copyText(`https://${domain}/${item.code}`),
            },
            { label: 'QR code', icon: 'qr-code', onSelect: () => openQrDialog(domain, item.code) },
          ]),
        })
      },
      empty: () => emptyState('link-2', 'No links', 'This member hasn’t created any links.'),
      onSignedOut,
    })
  }

  function mountInvites(): void {
    mountList<InviteView>(listRoot, {
      endpoint: `${path}/invites`,
      searchPlaceholder: 'Search invited email',
      filter: {
        param: 'state',
        label: 'All states',
        options: [
          ['waiting', 'Waiting'],
          ['accepted', 'Accepted'],
          ['expired', 'Expired'],
        ],
      },
      noun: ['invite', 'invites'],
      renderRow: (item) => inviteRow(item, settings.timeZone, true),
      empty: () => emptyState('mail', 'No invites sent', 'Invites this member sends appear here.'),
      onSignedOut,
    })
  }

  async function mountApps(): Promise<void> {
    const res = await api(`${path}/apps`)
    if (!root.isConnected) return
    if (res.status === 401) {
      onSignedOut()
      return
    }
    if (res.status !== 200) {
      listRoot.replaceChildren(loadError())
      return
    }
    const apps = (res.body as { items?: ConnectedApp[] }).items ?? []
    const list = h('div', { class: 'divide-y divide-base-300' })
    const empty = h('p', { class: 'text-base-content/70' }, 'No connected apps.')
    const rows: HTMLElement[] = []
    const sync = () => {
      list.replaceChildren(...rows)
      if (rows.length > 0) empty.classList.add('hidden')
      else empty.classList.remove('hidden')
    }
    for (const app of apps) {
      const row: HTMLElement = appRow(
        app,
        settings.timeZone,
        `${path}/apps`,
        'It loses access to this member’s links within a minute. They can connect it again later.',
        () => {
          rows.splice(rows.indexOf(row), 1)
          sync()
        },
      )
      rows.push(row)
    }
    sync()
    listRoot.replaceChildren(
      h(
        'div',
        { class: 'card bg-base-100 border border-base-300' },
        h('div', { class: 'card-body' }, list, empty),
      ),
    )
  }

  async function start(): Promise<void> {
    if (!(await refresh())) return
    if (tab === 'apps' && me.mcp !== undefined) await mountApps()
    else if (tab === 'invites') mountInvites()
    else mountLinks()
  }

  await start()
}
