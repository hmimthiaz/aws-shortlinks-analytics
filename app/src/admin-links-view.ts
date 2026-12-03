import { clear, h } from './dom.js'
import type { LinkLike } from './ui/badges.js'
import { pageHeader } from './ui/page.js'
import { openQrDialog } from './ui/qr.js'
import { emptyState, linkRow, rowMenu } from './ui/rows.js'
import { mountList } from './ui/list.js'
import { toast } from './ui/toast.js'
import type { ViewContext } from './view.js'
import { memberSettings } from './me.js'

interface AdminLink extends LinkLike {
  code: string
  createdAt: string
  destination?: string
  clicks?: number
  ownerId?: string
  owner?: { email: string; name?: string; picture?: string }
}

const ID_EDGE = 4

export function ownerOf(link: {
  ownerId?: string
  owner?: { email: string; name?: string }
}): { label: string; href: string } | undefined {
  if (!link.ownerId) return undefined
  const href = `#/admin/members/${encodeURIComponent(link.ownerId)}`
  if (link.owner) return { label: link.owner.name ?? link.owner.email, href }
  const id = link.ownerId
  const label = id.length > ID_EDGE * 2 ? `${id.slice(0, ID_EDGE)}…${id.slice(-ID_EDGE)}` : id
  return { label, href }
}

async function copyShortUrl(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url)
    toast('Copied')
  } catch {
    toast("Couldn't copy. Select the text instead.", 'error')
  }
}

export function renderAdminLinks(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { domain } = ctx.me
  const settings = memberSettings(ctx.me)
  clear(root)
  root.append(
    pageHeader({
      title: 'All links',
      description: `Every short link on ${domain}, newest first.`,
    }),
  )
  const listRoot = h('div')
  root.append(listRoot)
  mountList<AdminLink>(listRoot, {
    endpoint: '/api/admin/links',
    searchPlaceholder: 'Search code or destination',
    filter: {
      param: 'status',
      label: 'Filter by status',
      options: [
        ['', 'All statuses'],
        ['active', 'Active'],
        ['paused', 'Paused'],
        ['hold', 'Safety hold'],
        ['admin', 'Disabled by admin'],
        ['removed', 'Removed'],
        ['deleted', 'Deleted'],
      ],
    },
    noun: ['link', 'links'],
    renderRow: (item) => {
      const code = encodeURIComponent(item.code)
      return linkRow(item, {
        domain,
        timeZone: settings.timeZone,
        owner: ownerOf(item),
        menu: rowMenu([
          { label: 'Edit', icon: 'pencil', href: `#/links/${code}` },
          { label: 'Stats', icon: 'chart-column', href: `#/links/${code}/stats` },
          {
            label: 'Copy short URL',
            icon: 'copy',
            onSelect: () => void copyShortUrl(`https://${domain}/${item.code}`),
          },
          { label: 'QR code', icon: 'qr-code', onSelect: () => openQrDialog(domain, item.code) },
        ]),
      })
    },
    empty: () => emptyState('globe', 'No links yet', 'Links members create appear here.'),
    onSignedOut: ctx.onSignedOut,
  })
  return Promise.resolve()
}
