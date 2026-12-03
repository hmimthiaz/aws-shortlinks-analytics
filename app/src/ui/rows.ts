import { h } from '../dom.js'
import { formatDate } from '../format.js'
import { linkBadge, linkState, type LinkLike } from './badges.js'
import { icon, type IconName } from './icons.js'
import { toast } from './toast.js'

type MetaPiece = Node | string | undefined | false

const ROW = 'flex items-center gap-3 px-4 py-3 border-b border-base-300 last:border-b-0'

function joined(pieces: MetaPiece[]): (Node | string)[] {
  const kept = pieces.filter((piece): piece is Node | string => Boolean(piece))
  return kept.flatMap((piece, i) =>
    i === 0 ? [piece] : [h('span', { 'aria-hidden': 'true' }, '·'), piece],
  )
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast('Copied')
  } catch {
    toast("Couldn't copy. Select the text instead.", 'error')
  }
}

export function row(parts: {
  lead?: Node
  title: (Node | string)[]
  body?: Node
  meta: MetaPiece[]
  side?: Node
  actions?: Node[]
}): HTMLElement {
  const main = h(
    'div',
    { class: 'min-w-0 flex-1' },
    h('div', { class: 'flex items-center gap-2 min-w-0 font-medium' }, ...parts.title),
  )
  if (parts.body) main.append(parts.body)
  const meta = joined(parts.meta)
  if (meta.length > 0)
    main.append(
      h(
        'div',
        { class: 'flex flex-wrap items-center gap-x-1.5 text-xs text-base-content/60 mt-0.5' },
        ...meta,
      ),
    )
  const li = h('li', { class: ROW })
  if (parts.lead) li.append(parts.lead)
  li.append(main)
  if (parts.side) li.append(parts.side)
  if (parts.actions && parts.actions.length > 0)
    li.append(h('div', { class: 'flex items-center gap-1 shrink-0' }, ...parts.actions))
  return li
}

function destinationLine(destination: string | undefined): Node[] {
  if (!destination) return []
  try {
    const url = new URL(destination)
    return [
      h(
        'span',
        { class: 'truncate', title: destination },
        h('span', { class: 'text-base-content/80' }, url.host),
        `${url.pathname === '/' ? '' : url.pathname}${url.search}${url.hash}`,
      ),
    ]
  } catch {
    return [h('span', { class: 'truncate', title: destination }, destination)]
  }
}

function ownerLink(owner: { label: string; href: string } | undefined): Node | undefined {
  return owner ? h('a', { class: 'link link-hover', href: owner.href }, owner.label) : undefined
}

function clicksText(clicks: number): string {
  return `${clicks.toLocaleString('en-GB')} ${clicks === 1 ? 'click' : 'clicks'}`
}

export function linkRow(
  link: LinkLike & { code: string; destination?: string; createdAt: string; clicks?: number },
  o: {
    domain: string
    timeZone: string
    owner?: { label: string; href: string }
    menu: HTMLElement
  },
): HTMLElement {
  const shortLink = `${o.domain}/${link.code}`
  const date = formatDate(link.createdAt, o.timeZone)
  const title = h(
    'div',
    { class: 'flex items-center gap-2 min-w-0' },
    h(
      'a',
      {
        class: 'font-medium mono link link-hover truncate',
        href: `#/links/${encodeURIComponent(link.code)}`,
      },
      shortLink,
    ),
    copyButton(`https://${shortLink}`),
  )
  if (linkState(link) !== 'active') title.append(linkBadge(link))
  const desktopMeta = h(
    'span',
    { class: 'hidden sm:inline-flex items-center gap-x-1.5 shrink-0' },
    h('span', { 'aria-hidden': 'true' }, '·'),
    ...joined([date, ownerLink(o.owner)]),
  )
  const second = h(
    'div',
    { class: 'flex items-center gap-x-1.5 min-w-0 text-xs text-base-content/60 mt-0.5' },
    ...destinationLine(link.destination),
    desktopMeta,
  )
  const phone = h(
    'div',
    {
      class: 'flex flex-wrap items-center gap-x-1.5 text-xs text-base-content/60 mt-0.5 sm:hidden',
    },
    ...joined([
      link.clicks === undefined ? undefined : clicksText(link.clicks),
      date,
      ownerLink(o.owner),
    ]),
  )
  const li = h('li', { class: ROW }, h('div', { class: 'min-w-0 flex-1' }, title, second, phone))
  if (link.clicks !== undefined)
    li.append(
      h(
        'div',
        { class: 'hidden sm:flex flex-col items-end shrink-0' },
        h('span', { class: 'font-medium tabular-nums' }, link.clicks.toLocaleString('en-GB')),
        h('span', { class: 'text-xs text-base-content/60' }, 'clicks'),
      ),
    )
  li.append(o.menu)
  return li
}

export function rowMenu(
  items: { label: string; icon: IconName; href?: string; onSelect?: () => void }[],
): HTMLElement {
  const list = h('ul', {
    tabindex: '0',
    class:
      'dropdown-content menu bg-base-100 rounded-box border border-base-300 z-10 w-52 p-2 shadow-sm',
  })
  for (const item of items) {
    const entry = item.href
      ? h('a', { href: item.href }, icon(item.icon), item.label)
      : h('button', { type: 'button' }, icon(item.icon), item.label)
    entry.addEventListener('click', () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      item.onSelect?.()
    })
    list.append(h('li', {}, entry))
  }
  return h(
    'div',
    { class: 'dropdown dropdown-end' },
    h(
      'div',
      {
        tabindex: '0',
        role: 'button',
        class: 'btn btn-ghost btn-xs btn-square',
        'aria-label': 'More actions',
      },
      icon('ellipsis'),
    ),
    list,
  )
}

export function copyButton(text: string): HTMLElement {
  const button = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-xs btn-square hidden sm:inline-flex',
      'aria-label': 'Copy short link',
    },
    icon('copy'),
  )
  button.addEventListener('click', () => void copy(text))
  return button
}

export function emptyState(
  iconName: IconName,
  title: string,
  body: string,
  action?: Node,
): HTMLElement {
  const box = h(
    'div',
    { class: 'flex flex-col items-center text-center gap-2 px-4 py-12' },
    icon(iconName, 'size-8 opacity-50'),
    h('h2', { class: 'font-semibold' }, title),
    h('p', { class: 'text-sm text-base-content/70 max-w-sm' }, body),
  )
  if (action) box.append(action)
  return box
}
