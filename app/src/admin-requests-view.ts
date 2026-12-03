import { api } from './api.js'
import { avatar, personLabel } from './avatar.js'
import { clear, h } from './dom.js'
import { errorText, formatDate } from './format.js'
import { busy } from './ui/busy.js'
import { confirmDialog } from './ui/confirm.js'
import { openDialog } from './ui/dialog.js'
import { icon } from './ui/icons.js'
import { mountList } from './ui/list.js'
import { noteLine, pageHeader } from './ui/page.js'
import { emptyState, row } from './ui/rows.js'
import { toast } from './ui/toast.js'
import type { ViewContext } from './view.js'
import { memberSettings } from './me.js'

interface RequestItem {
  googleSub: string
  email: string
  reason: string
  state: string
  createdAt: string
  expiresAt: string
  name?: string
  picture?: string
}

const SHORT_ID_MIN = 9
const SHORT_ID_EDGE = 4

export function shortId(sub: string): string {
  if (sub.length < SHORT_ID_MIN) return sub
  return `${sub.slice(0, SHORT_ID_EDGE)}…${sub.slice(-SHORT_ID_EDGE)}`
}

export function answerError(
  code: string | undefined,
  body: unknown,
): { text: string; reload: boolean } {
  if (code === 'already_member') return { text: 'This person is already a member.', reload: false }
  if (code === 'blocked') return { text: 'This person is blocked.', reload: false }
  if (code === 'request_changed') return { text: errorText(body), reload: true }
  if (code === 'request_not_pending')
    return { text: 'This request was already answered.', reload: true }
  return { text: errorText(body), reload: false }
}

function errorCode(body: unknown): string | undefined {
  const code = (body as { error?: unknown } | null)?.error
  return typeof code === 'string' ? code : undefined
}

function showReason(item: RequestItem): void {
  const close = h('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, 'Close')
  const dialog = openDialog([
    h(
      'div',
      { class: 'flex items-center gap-3 mb-3' },
      avatar(item, 'md'),
      h(
        'div',
        { class: 'min-w-0' },
        h('h3', { class: 'font-medium truncate' }, personLabel(item)),
        h('div', { class: 'text-xs text-base-content/50 font-mono break-all' }, item.googleSub),
      ),
    ),
    h('blockquote', { class: 'border-l-2 border-base-300 pl-3 whitespace-pre-wrap' }, item.reason),
    h('div', { class: 'modal-action' }, close),
  ])
  close.addEventListener('click', () => dialog.close())
}

export async function renderAdminRequests(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  const rejected = ctx.route.name === 'adminRequests' && ctx.route.state === 'rejected'
  const { pendingRequestDays, rejectionCooldownDays } = memberSettings(me)
  const timeZone = memberSettings(me).timeZone
  clear(root)

  async function answer(
    item: RequestItem,
    verb: 'approve' | 'reject',
    reload: () => void,
  ): Promise<boolean> {
    const res = await api(`/api/admin/requests/${encodeURIComponent(item.googleSub)}/${verb}`, {
      method: 'POST',
      body: { createdAt: item.createdAt },
    })
    if (res.status === 401) {
      onSignedOut()
      return false
    }
    if (res.status === 200) {
      toast(
        verb === 'approve' ? 'Approved. They can sign in now.' : 'Request rejected',
        verb === 'approve' ? 'success' : 'info',
      )
      reload()
      return true
    }
    const failure = answerError(errorCode(res.body), res.body)
    toast(failure.text, 'error')
    if (failure.reload) reload()
    return false
  }

  function actions(item: RequestItem, reload: () => void): Node[] {
    const reject = h(
      'button',
      { type: 'button', class: 'btn btn-sm btn-ghost text-error' },
      icon('x'),
      h('span', { class: 'hidden sm:inline' }, 'Reject'),
    )
    reject.addEventListener('click', () => {
      confirmDialog({
        title: 'Reject this request?',
        body: `${item.email} can ask again after ${rejectionCooldownDays} days.`,
        confirmLabel: 'Reject',
        onConfirm: async () => {
          await answer(item, 'reject', reload)
          return undefined
        },
      })
    })
    const approve = h(
      'button',
      { type: 'button', class: 'btn btn-sm btn-primary' },
      icon('check'),
      h('span', { class: 'hidden sm:inline' }, 'Approve'),
    ) as HTMLButtonElement
    approve.addEventListener('click', () => {
      const restore = busy(approve, 'Approving…')
      void answer(item, 'approve', reload).then((ok) => {
        if (!ok) restore()
      })
    })
    return [reject, approve]
  }

  function renderRow(item: RequestItem, reload: () => void): HTMLElement {
    const reason = h(
      'button',
      { type: 'button', class: 'text-left line-clamp-2 hover:underline', title: 'Read in full' },
      item.reason,
    )
    reason.addEventListener('click', () => showReason(item))
    return row({
      lead: avatar(item, 'sm'),
      title: [h('span', { class: 'font-medium truncate' }, item.name ?? item.email)],
      body: reason,
      meta: [
        item.name === undefined ? undefined : item.email,
        `Asked ${formatDate(item.createdAt, timeZone)}`,
        `${rejected ? 'Can ask again' : 'Expires'} ${formatDate(item.expiresAt, timeZone)}`,
        h(
          'span',
          { class: 'font-mono', title: `Google ID ${item.googleSub}` },
          shortId(item.googleSub),
        ),
      ],
      actions: rejected ? undefined : actions(item, reload),
    })
  }

  const listRoot = h('div')
  root.append(
    pageHeader({
      title: 'Join requests',
      description: 'People who signed in without an invite and asked to join.',
    }),
    listRoot,
  )
  mountList<RequestItem>(listRoot, {
    endpoint: '/api/admin/requests',
    baseParams: { state: rejected ? 'rejected' : 'pending' },
    tabs: [
      { href: '#/admin/requests', label: 'Pending', countKey: 'pending', active: !rejected },
      {
        href: '#/admin/requests/rejected',
        label: 'Rejected',
        countKey: 'rejected',
        active: rejected,
      },
    ],
    searchPlaceholder: 'Search email, name, Google ID or reason',
    noun: ['request', 'requests'],
    note: noteLine(
      rejected
        ? `Rejected people can ask again after ${rejectionCooldownDays} days.`
        : `Pending requests expire after ${pendingRequestDays} days if nobody answers.`,
    ),
    renderRow,
    empty: () =>
      emptyState(
        'inbox',
        rejected ? 'No rejected requests' : 'All caught up',
        rejected
          ? 'Rejected requests appear here until the person can ask again.'
          : 'New requests to join appear here.',
      ),
    onSignedOut,
  })
  await Promise.resolve()
}
