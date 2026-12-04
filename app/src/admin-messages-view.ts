import {
  CONTACT_TOPIC_LABELS,
  CONTACT_TOPICS,
  type ContactTopic,
} from '../../src/shared/contact.js'
import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, formatDate } from './format.js'
import { memberSettings } from './me.js'
import { showUnreadMessages } from './shell.js'
import { confirmDialog } from './ui/confirm.js'
import { openDialog } from './ui/dialog.js'
import { mountList } from './ui/list.js'
import { noteLine, pageHeader } from './ui/page.js'
import { emptyState, row } from './ui/rows.js'
import { toast } from './ui/toast.js'
import type { ViewContext } from './view.js'

interface MessageItem {
  id: string
  receivedAt: string
  topic: ContactTopic
  name: string
  email: string
  message: string
  shortLink?: string
  score?: number
  read: boolean
  expiresAt: string
}

function messagePath(item: MessageItem): string {
  return `/api/admin/messages/${encodeURIComponent(item.id)}`
}

function linkCode(shortLink: string): string {
  return shortLink.split('/').filter(Boolean).pop() ?? ''
}

export async function renderAdminMessages(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  const { timeZone } = memberSettings(me)
  clear(root)

  async function send(
    item: MessageItem,
    options: { method: 'PATCH' | 'DELETE'; body?: unknown },
  ): Promise<boolean> {
    const res = await api(messagePath(item), options)
    if (res.status === 401) {
      onSignedOut()
      return false
    }
    if (res.status >= 200 && res.status < 300) return true
    toast(errorText(res.body), 'error')
    return false
  }

  function showMessage(item: MessageItem, reload: () => void): void {
    const details = [
      item.email,
      CONTACT_TOPIC_LABELS[item.topic],
      formatDate(item.receivedAt, timeZone),
      item.score === undefined ? undefined : `Score ${item.score}`,
    ].filter((piece): piece is string => piece !== undefined)
    const close = h('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, 'Close')
    const unread = h('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, 'Mark unread')
    const remove = h(
      'button',
      { type: 'button', class: 'btn btn-sm btn-ghost text-error' },
      'Delete',
    )
    const reply = h(
      'a',
      { class: 'btn btn-sm btn-primary', href: `mailto:${item.email}` },
      'Reply by email',
    )
    const content: Node[] = [
      h('h3', { class: 'font-semibold text-base' }, item.name),
      h('div', { class: 'text-xs text-base-content/60 mt-1' }, details.join(' · ')),
      h('p', { class: 'mt-3 whitespace-pre-wrap break-words' }, item.message),
    ]
    if (item.topic === 'harm' && item.shortLink) {
      const code = linkCode(item.shortLink)
      content.push(
        h(
          'div',
          { class: 'mt-3 text-sm' },
          h('div', { class: 'font-mono break-all' }, item.shortLink),
          h(
            'a',
            { class: 'btn btn-sm mt-2', href: `#/links/${encodeURIComponent(code)}` },
            'Open link page',
          ),
        ),
      )
    }
    content.push(h('div', { class: 'modal-action flex-wrap' }, close, unread, remove, reply))
    const dialog = openDialog(content)
    close.addEventListener('click', () => dialog.close())
    unread.addEventListener('click', () => {
      void send(item, { method: 'PATCH', body: { read: false } }).then((ok) => {
        if (!ok) return
        dialog.close()
        reload()
      })
    })
    remove.addEventListener('click', () => {
      confirmDialog({
        title: 'Delete this message?',
        body: `The message from ${item.name} will be removed for good.`,
        confirmLabel: 'Delete',
        onConfirm: async () => {
          if (await send(item, { method: 'DELETE' })) {
            toast('Message deleted.', 'success')
            dialog.close()
            reload()
          }
          return undefined
        },
      })
    })
  }

  function open(item: MessageItem, reload: () => void): void {
    showMessage(item, reload)
    if (!item.read)
      void send(item, { method: 'PATCH', body: { read: true } }).then((ok) => {
        if (ok) reload()
      })
  }

  function renderRow(item: MessageItem, reload: () => void): HTMLElement {
    const body = h(
      'button',
      { type: 'button', class: 'text-left line-clamp-2 hover:underline', title: 'Read in full' },
      item.message,
    )
    body.addEventListener('click', () => open(item, reload))
    return row({
      lead: item.read
        ? undefined
        : h('span', { class: 'badge badge-xs badge-primary', 'aria-label': 'Unread' }),
      title: [h('span', { class: item.read ? 'truncate' : 'font-semibold truncate' }, item.name)],
      body,
      meta: [
        item.email,
        h('span', { class: 'badge badge-ghost' }, CONTACT_TOPIC_LABELS[item.topic]),
        formatDate(item.receivedAt, timeZone),
      ],
    })
  }

  const listRoot = h('div')
  root.append(
    pageHeader({
      title: 'Messages',
      description: 'Messages sent through the contact form on the public site.',
    }),
    listRoot,
  )
  mountList<MessageItem>(listRoot, {
    endpoint: '/api/admin/messages',
    searchPlaceholder: 'Search name, email or short link',
    filter: {
      param: 'topic',
      label: 'All topics',
      options: CONTACT_TOPICS.map((t): [string, string] => [t, CONTACT_TOPIC_LABELS[t]]),
    },
    noun: ['message', 'messages'],
    note: noteLine(
      'Messages are deleted automatically after the retention period in the deploy config.',
    ),
    renderRow,
    empty: () => emptyState('mail', 'No messages', 'Messages from the contact form appear here.'),
    onSignedOut,
    onCounts: (counts) => {
      if (typeof counts.unread === 'number') showUnreadMessages(counts.unread)
    },
  })
  await Promise.resolve()
}
