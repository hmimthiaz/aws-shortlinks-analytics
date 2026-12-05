import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, formatDate } from './format.js'
import { icon } from './ui/icons.js'
import { mountList } from './ui/list.js'
import { busy } from './ui/busy.js'
import { pageHeader, noteLine } from './ui/page.js'
import { openQrDialog } from './ui/qr.js'
import { emptyState, linkRow, row, rowMenu } from './ui/rows.js'
import { toast } from './ui/toast.js'
import type { LinkLike } from './ui/badges.js'
import type { ViewContext } from './view.js'
import { memberSettings } from './me.js'

type LinkItem = LinkLike & {
  code: string
  createdAt: string
  destination?: string
  clicks?: number
  restoreUntil?: string
  deletedBy?: 'admin'
}

const STATUS_OPTIONS: [string, string][] = [
  ['active', 'Active'],
  ['paused', 'Paused'],
  ['hold', 'Safety hold'],
  ['admin', 'Disabled by admin'],
]

async function copyShortUrl(domain: string, code: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(`https://${domain}/${code}`)
    toast('Copied')
  } catch {
    toast("Couldn't copy. Select the text instead.", 'error')
  }
}

export function renderLinks(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  const deleted = ctx.route.name === 'deleted'
  const days = memberSettings(me).deletedLinkRecoveryDays
  const timeZone = memberSettings(me).timeZone
  clear(root)

  const newLink = h(
    'a',
    { href: '#/new', class: 'btn btn-primary btn-sm hidden sm:inline-flex' },
    icon('plus'),
    'New link',
  )
  const listRoot = h('div')
  root.append(
    pageHeader({
      title: 'My links',
      description:
        'Short links you created. Each one counts clicks and checks its destination for safety.',
      actions: [newLink],
    }),
    listRoot,
  )

  const tabs = [
    { href: '#/', label: 'Active', countKey: 'active', active: !deleted },
    { href: '#/deleted', label: 'Deleted', countKey: 'deleted', active: deleted },
  ]

  if (!deleted) {
    mountList<LinkItem>(listRoot, {
      endpoint: '/api/links',
      tabs,
      searchPlaceholder: 'Search code or destination',
      filter: { param: 'status', label: 'All statuses', options: STATUS_OPTIONS },
      noun: ['link', 'links'],
      renderRow: (link) => {
        const code = encodeURIComponent(link.code)
        return linkRow(link, {
          domain: me.domain,
          timeZone,
          menu: rowMenu([
            { label: 'Edit', icon: 'pencil', href: `#/links/${code}` },
            { label: 'Stats', icon: 'chart-column', href: `#/links/${code}/stats` },
            {
              label: 'Copy short URL',
              icon: 'copy',
              onSelect: () => void copyShortUrl(me.domain, link.code),
            },
            {
              label: 'QR code',
              icon: 'qr-code',
              onSelect: () => openQrDialog(me.domain, link.code),
            },
          ]),
        })
      },
      empty: () =>
        emptyState(
          'link-2',
          'No links yet',
          'Create your first short link. It takes a few seconds and starts counting clicks straight away.',
          h('a', { href: '#/new', class: 'btn btn-primary btn-sm' }, icon('plus'), 'New link'),
        ),
      onSignedOut,
    })
    return Promise.resolve()
  }

  mountList<LinkItem>(listRoot, {
    endpoint: '/api/links',
    baseParams: { deleted: '1' },
    tabs,
    searchPlaceholder: 'Search code or destination',
    noun: ['link', 'links'],
    note: noteLine(
      `Deleted links stop working right away. Restore one within ${days} days, after that its code is never reused.`,
    ),
    renderRow: (link, reload) => {
      if (link.deletedBy === 'admin' && !me.isAdmin) {
        return row({
          title: [
            h('span', { class: 'font-mono text-base-content/60' }, `${me.domain}/${link.code}`),
            h(
              'span',
              { class: 'badge badge-sm badge-error badge-soft gap-1' },
              icon('shield-alert'),
              'Removed by an admin',
            ),
          ],
          meta: [h('span', { class: 'break-all' }, link.destination ?? '')],
          actions: [],
        })
      }
      const restore = h(
        'button',
        { type: 'button', class: 'btn btn-xs' },
        icon('undo-2'),
        'Restore',
      ) as HTMLButtonElement
      restore.addEventListener('click', () => {
        void (async () => {
          const done = busy(restore, 'Restoring…')
          const res = await api(`/api/links/${encodeURIComponent(link.code)}/restore`, {
            method: 'POST',
          })
          done()
          if (res.status === 401) {
            onSignedOut()
            return
          }
          if (res.status !== 200) {
            toast(errorText(res.body), 'error')
            return
          }
          toast('Link restored. It works again within 60 seconds.')
          reload()
        })()
      })
      return row({
        title: [
          h('span', { class: 'font-mono text-base-content/60' }, `${me.domain}/${link.code}`),
          h(
            'span',
            { class: 'badge badge-sm badge-warning badge-soft gap-1' },
            icon('clock'),
            `Restore until ${link.restoreUntil ? formatDate(link.restoreUntil, timeZone) : ''}`,
          ),
        ],
        meta: [h('span', { class: 'break-all' }, link.destination ?? '')],
        actions: [restore],
      })
    },
    empty: () =>
      emptyState(
        'trash-2',
        'Nothing deleted',
        `Links you delete show up here for ${days} days so you can bring them back.`,
      ),
    onSignedOut,
  })
  return Promise.resolve()
}
