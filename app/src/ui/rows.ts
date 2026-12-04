import { h } from '../dom.js'
import { formatDate, type InviteView } from '../format.js'
import { inviteBadge, linkBadge, linkState, type LinkLike } from './badges.js'
import { icon, type IconName } from './icons.js'
import { toast } from './toast.js'

type MetaPiece = Node | string | undefined | false

const ROW_LINE =
  'px-4 py-3 border-b border-base-300 last:border-b-0 first:rounded-t-box hover:bg-base-200/50'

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
    h('div', { class: 'flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0' }, ...parts.title),
  )
  if (parts.body) main.append(h('div', { class: 'text-sm mt-1' }, parts.body))
  const pieces = parts.meta.filter((piece): piece is Node | string => Boolean(piece))
  if (pieces.length > 0)
    main.append(
      h(
        'div',
        { class: 'text-xs text-base-content/60 mt-1 flex flex-wrap gap-x-1.5 gap-y-0.5' },
        ...joined(pieces.map((piece) => h('span', { class: 'min-w-0' }, piece))),
      ),
    )
  const li = h('li', { class: `flex flex-wrap items-start gap-x-3 gap-y-2 ${ROW_LINE}` })
  if (parts.lead) li.append(h('div', { class: 'shrink-0' }, parts.lead))
  li.append(main)
  if (parts.side) li.append(h('div', { class: 'shrink-0 text-right' }, parts.side))
  if (parts.actions && parts.actions.length > 0)
    li.append(
      h(
        'div',
        { class: 'flex flex-wrap gap-1 items-center justify-end w-full sm:w-auto shrink-0' },
        ...parts.actions,
      ),
    )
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
    { class: 'flex flex-wrap items-center gap-x-2 gap-y-1' },
    h(
      'a',
      {
        class: 'font-medium mono link link-hover',
        href: `#/links/${encodeURIComponent(link.code)}`,
      },
      shortLink,
    ),
    copyButton(`https://${shortLink}`),
  )
  if (linkState(link) !== 'active') title.append(linkBadge(link))
  // A link has no clicks attribute until the stats job first counts it; a removed one has none to show.
  const clicks = linkState(link) === 'removed' ? undefined : (link.clicks ?? 0)
  const destination = destinationLine(link.destination)
  const desktopMeta = h(
    'span',
    { class: 'hidden sm:inline-flex items-center gap-x-1.5 whitespace-nowrap' },
    // A removed link keeps no destination, so its line starts with the date.
    ...(destination.length > 0 ? [h('span', { 'aria-hidden': 'true' }, '·')] : []),
    ...joined([date, ownerLink(o.owner)]),
  )
  const second = h(
    'div',
    { class: 'text-xs text-base-content/60 mt-0.5 flex gap-x-1.5 min-w-0' },
    ...destination,
    desktopMeta,
  )
  const phone = h(
    'div',
    {
      class: 'sm:hidden flex flex-wrap items-center gap-x-1.5 text-xs text-base-content/60 mt-0.5',
    },
    ...joined([
      clicks === undefined ? undefined : h('span', { class: 'tabular-nums' }, clicksText(clicks)),
      date,
      ownerLink(o.owner),
    ]),
  )
  const li = h(
    'li',
    { class: `flex items-center gap-3 ${ROW_LINE}` },
    h('div', { class: 'min-w-0 flex-1' }, title, second, phone),
  )
  if (clicks !== undefined)
    li.append(
      h(
        'div',
        { class: 'hidden sm:block text-right shrink-0' },
        h('div', { class: 'font-medium tabular-nums' }, clicks.toLocaleString('en-GB')),
        h('div', { class: 'text-xs text-base-content/50' }, 'clicks'),
      ),
    )
  li.append(h('div', { class: 'shrink-0' }, o.menu))
  return li
}

// Opens a menu upward when it would run past the bottom of the window and there is more room above.
export function opensUp(spaceBelow: number, spaceAbove: number, menuHeight: number): boolean {
  return spaceBelow < menuHeight && spaceAbove > spaceBelow
}

function menuOpensUp(trigger: HTMLElement, menu: HTMLElement): boolean {
  if (typeof trigger.getBoundingClientRect !== 'function') return false
  const box = trigger.getBoundingClientRect()
  return opensUp(globalThis.innerHeight - box.bottom, box.top, menu.offsetHeight + 8)
}

export function rowMenu(
  items: { label: string; icon: IconName; href?: string; onSelect?: () => void }[],
): HTMLElement {
  const list = h('ul', {
    tabindex: '0',
    class:
      'dropdown-content menu bg-base-100 border border-base-300 rounded-box w-44 shadow-lg z-10',
  })
  const trigger = h(
    'div',
    {
      tabindex: '0',
      role: 'button',
      class: 'btn btn-ghost btn-xs btn-square',
      'aria-label': 'More actions',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
    },
    icon('ellipsis'),
  )
  // dropdown-close overrides daisyUI's focus-within opening, so focus can rest on the trigger.
  const wrapper = h('div', { class: 'dropdown dropdown-end dropdown-close' }, trigger, list)
  const setOpen = (open: boolean): void => {
    wrapper.classList.toggle('dropdown-close', !open)
    // Measured once shown: a closed menu has no height.
    if (open) wrapper.classList.toggle('dropdown-top', menuOpensUp(trigger, list))
    trigger.setAttribute('aria-expanded', String(open))
  }
  trigger.addEventListener('click', () => setOpen(wrapper.classList.contains('dropdown-close')))
  trigger.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'ArrowDown') return
    event.preventDefault()
    setOpen(true)
  })
  wrapper.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || wrapper.classList.contains('dropdown-close')) return
    setOpen(false)
    trigger.focus()
  })
  wrapper.addEventListener('focusout', (event) => {
    const next = event.relatedTarget as Node | null
    if (!next || !wrapper.contains(next)) setOpen(false)
  })
  for (const item of items) {
    const entry = item.href
      ? h('a', { href: item.href }, icon(item.icon), item.label)
      : h('button', { type: 'button' }, icon(item.icon), item.label)
    entry.addEventListener('click', () => {
      setOpen(false)
      trigger.focus()
      item.onSelect?.()
    })
    list.append(h('li', {}, entry))
  }
  return wrapper
}

export function copyButton(text: string): HTMLElement {
  const button = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-xs btn-square hidden sm:inline-flex opacity-60 hover:opacity-100',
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
    { class: 'text-center py-16 px-4' },
    h('div', { class: 'text-base-content/30 inline-flex mb-3' }, icon(iconName, 'size-10')),
    h('h2', { class: 'font-semibold' }, title),
    h('p', { class: 'text-base-content/60 mt-1 max-w-sm mx-auto' }, body),
  )
  if (action) box.append(h('div', { class: 'mt-4' }, action))
  return box
}

export function emptyCard(
  iconName: IconName,
  title: string,
  body: string,
  action?: Node,
): HTMLElement {
  return h(
    'div',
    { class: 'card bg-base-100 border border-base-300' },
    emptyState(iconName, title, body, action),
  )
}

const ID_EDGE = 4

export function shortId(id: string): string {
  return id.length > ID_EDGE * 2 ? `${id.slice(0, ID_EDGE)}…${id.slice(-ID_EDGE)}` : id
}

export function memberHref(sub: string): string {
  return `#/admin/members/${encodeURIComponent(sub)}`
}

// An accepted invite is titled by who joined; the invited address may be gone by then.
export function inviteTitle(invite: InviteView): string {
  const profile = invite.acceptedByProfile
  const who = profile?.name ?? profile?.email
  if (who) return who
  if (invite.acceptedBy !== undefined || invite.state === 'accepted') return 'Invite accepted'
  return invite.email ?? '—'
}

// Only the admin receives the joiner's account ID; a member's list never carries it.
function joinedAs(sub: string): Node {
  const id = h('a', { class: 'link link-hover mono', href: memberHref(sub) }, shortId(sub))
  return h('span', {}, 'joined as ', id)
}

export function inviteRow(invite: InviteView, timeZone: string, isAdmin: boolean): HTMLElement {
  const expires = formatDate(invite.expiresAt, timeZone)
  const title = inviteTitle(invite)
  const sub = invite.acceptedBy
  const titleNode =
    isAdmin && sub !== undefined
      ? h('a', { class: 'font-medium truncate link link-hover', href: memberHref(sub) }, title)
      : h('span', { class: 'font-medium truncate' }, title)
  return row({
    title: [titleNode, inviteBadge(invite.state)],
    meta: [
      `Sent ${formatDate(invite.sentAt, timeZone)}`,
      invite.state === 'open' && `expires ${expires}`,
      invite.state === 'expired' && `expired ${expires}`,
      isAdmin && sub !== undefined && !invite.acceptedByProfile && joinedAs(sub),
    ],
  })
}
