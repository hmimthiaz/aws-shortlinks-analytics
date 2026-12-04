import { api } from './api.js'
import { avatar, personLabel } from './avatar.js'
import { h } from './dom.js'
import type { Me } from './me.js'
import { busy } from './ui/busy.js'
import { icon, type IconName } from './ui/icons.js'
import {
  applyAppearance,
  browserStorage,
  readAppearance,
  saveAppearance,
  type Appearance,
} from './ui/theme.js'
import { toast } from './ui/toast.js'

const SECTIONS = ['#/admin/members', '#/blocklist', '#/admin/requests', '#/admin/messages']

export function navActive(hash: string, href: string): boolean {
  const path = hash.split('?')[0] ?? ''
  if (href === '#/') {
    return ['', '#', '#/', '#/deleted'].includes(path) || path.startsWith('#/links/')
  }
  if (SECTIONS.includes(href)) return path === href || path.startsWith(`${href}/`)
  return path === href
}

export function signOutButton(className: string): HTMLButtonElement {
  const button = h('button', { type: 'button', class: className }, 'Sign out') as HTMLButtonElement
  button.addEventListener('click', () => {
    void (async () => {
      const done = busy(button, 'Signing out')
      const res = await api('/api/auth/logout', { method: 'POST' })
      const body = res.body as { logoutUrl?: unknown } | null
      if (typeof body === 'object' && body !== null && typeof body.logoutUrl === 'string') {
        location.assign(body.logoutUrl)
        return
      }
      done()
      toast('Sign-out failed. Try again.', 'error')
    })()
  })
  return button
}

function brand(domain: string): HTMLElement {
  return h(
    'a',
    { href: '#/', class: 'flex items-center gap-2 font-semibold text-base tracking-tight' },
    h('span', { class: 'brand-mark rounded-md p-1.5' }, icon('link-2')),
    domain,
  )
}

function navItem(href: string, name: IconName, label: string, extra?: Node): HTMLElement {
  const link = h('a', { href }, icon(name), label)
  if (extra) link.append(extra)
  return h('li', {}, link)
}

let messagesBadge: HTMLElement | undefined

export function showUnreadMessages(count: number): void {
  if (!messagesBadge) return
  messagesBadge.hidden = count <= 0
  messagesBadge.replaceChildren(count <= 0 ? '' : count > 99 ? '99+' : String(count))
}

function navMenu(me: Me): HTMLElement {
  const nav = h(
    'nav',
    {},
    h(
      'ul',
      { class: 'menu w-full px-3 mt-3 gap-0.5' },
      navItem('#/', 'list', 'My links'),
      navItem('#/invites', 'mail-plus', 'Invites'),
    ),
  )
  if (me.isAdmin) {
    const pending = me.pendingRequests ?? 0
    const badge =
      pending > 0
        ? h('span', { class: 'badge badge-sm badge-primary ml-auto' }, String(pending))
        : undefined
    messagesBadge = h('span', { class: 'badge badge-sm badge-primary ml-auto' })
    showUnreadMessages(me.unreadMessages ?? 0)
    nav.append(
      h(
        'ul',
        { class: 'menu w-full px-3 gap-0.5' },
        h('li', { class: 'menu-title text-xs uppercase tracking-wider' }, 'Admin'),
        navItem('#/admin/links', 'globe', 'All links'),
        navItem('#/admin/requests', 'inbox', 'Requests', badge),
        navItem('#/admin/messages', 'mail', 'Messages', messagesBadge),
        navItem('#/admin/members', 'users', 'Members'),
        navItem('#/admin/blocks', 'user-x', 'Blocked people'),
        navItem('#/blocklist', 'shield-ban', 'Blocklist'),
      ),
    )
  }
  return nav
}

const APPEARANCES: { value: Appearance; icon: IconName; label: string }[] = [
  { value: 'system', icon: 'monitor', label: 'System' },
  { value: 'light', icon: 'sun', label: 'Light' },
  { value: 'dark', icon: 'moon', label: 'Dark' },
]

function appearancePicker(): HTMLElement {
  const buttons = APPEARANCES.map(
    (choice) =>
      h(
        'button',
        { type: 'button', role: 'radio' },
        icon(choice.icon),
        h('span', { class: 'text-[11px]' }, choice.label),
      ) as HTMLButtonElement,
  )
  const mark = (current: Appearance): void => {
    APPEARANCES.forEach((choice, i) => {
      const chosen = choice.value === current
      buttons[i]!.setAttribute(
        'class',
        `btn btn-xs h-auto py-1.5 flex-col gap-0.5 ${chosen ? 'btn-primary' : 'btn-ghost'}`,
      )
      buttons[i]!.setAttribute('aria-checked', String(chosen))
    })
  }
  APPEARANCES.forEach((choice, i) => {
    buttons[i]!.addEventListener('click', () => {
      saveAppearance(browserStorage(), choice.value)
      applyAppearance(document.documentElement, choice.value)
      mark(choice.value)
    })
  })
  mark(readAppearance(browserStorage()))
  return h(
    'div',
    { class: 'flex flex-col items-stretch gap-1 hover:bg-transparent cursor-default' },
    h('span', { class: 'text-xs text-base-content/60', id: 'appearance-label' }, 'Appearance'),
    h(
      'div',
      {
        role: 'radiogroup',
        'aria-labelledby': 'appearance-label',
        class: 'grid grid-cols-3 gap-1',
      },
      ...buttons,
    ),
  )
}

function userMenu(me: Me): HTMLElement {
  const signOut = signOutButton('')
  signOut.prepend(icon('log-out'))
  return h(
    'div',
    { class: 'dropdown dropdown-top w-full' },
    h(
      'div',
      {
        tabindex: '0',
        role: 'button',
        class: 'btn btn-ghost w-full justify-start h-auto py-2 font-normal',
      },
      avatar(me, 'sm'),
      h(
        'span',
        { class: 'min-w-0 text-left' },
        h('span', { class: 'block truncate text-xs font-medium' }, personLabel(me)),
        h('span', { class: 'block text-xs text-base-content/50' }, me.isAdmin ? 'Admin' : 'Member'),
      ),
      icon('chevrons-up-down', 'ml-auto opacity-50'),
    ),
    h(
      'ul',
      {
        tabindex: '0',
        class:
          'dropdown-content menu bg-base-100 rounded-box border border-base-300 w-full shadow-lg mb-2 p-2 z-50',
      },
      navItem('#/account', 'user', 'Account'),
      h('li', {}, appearancePicker()),
      h('li', {}, signOut),
    ),
  )
}

function markActive(nav: HTMLElement): void {
  for (const link of nav.querySelectorAll('a[href]')) {
    link.classList.toggle('menu-active', navActive(location.hash, link.getAttribute('href') ?? ''))
  }
}

export function appFooter(
  me: Pick<Me, 'domain' | 'contactForm' | 'contactEmail'>,
  year = new Date().getFullYear(),
): HTMLElement {
  const site = `https://${me.domain}`
  const contact = me.contactForm ? `${site}/contact` : `mailto:${me.contactEmail}`
  const link = (href: string, label: string): HTMLElement =>
    h('a', { href, class: 'link link-hover' }, label)
  return h(
    'footer',
    { class: 'app-footer w-full max-w-5xl mx-auto px-4 md:px-8' },
    h(
      'div',
      {
        class:
          'border-t border-base-300 py-4 flex flex-wrap items-center justify-between gap-2 text-xs text-base-content/60',
      },
      h('span', {}, `© ${year} `, h('span', { class: 'sunset-text font-semibold' }, me.domain)),
      h(
        'nav',
        { class: 'flex gap-2', 'aria-label': 'Site' },
        link(contact, 'Contact'),
        '·',
        link(`${site}/privacy`, 'Privacy'),
        '·',
        link(`${site}/terms`, 'Terms'),
      ),
    ),
  )
}

export function renderShell(page: HTMLElement, me: Me): HTMLElement {
  const toggle = h('input', {
    id: 'nav',
    type: 'checkbox',
    class: 'drawer-toggle',
  }) as HTMLInputElement
  const slot = h('main', { class: 'flex-1 p-4 md:p-8 max-w-5xl w-full mx-auto' })
  const menu = navMenu(me)
  const shell = h(
    'div',
    { class: 'drawer lg:drawer-open max-w-7xl mx-auto app-column' },
    toggle,
    h(
      'div',
      { class: 'drawer-content content-top flex flex-col min-h-screen' },
      h(
        'div',
        { class: 'navbar bg-base-100 border-b border-base-300 lg:hidden' },
        h(
          'label',
          { for: 'nav', class: 'btn btn-ghost btn-sm btn-square', 'aria-label': 'Open menu' },
          icon('menu'),
        ),
        h('a', { href: '#/', class: 'font-semibold ml-2' }, me.domain),
        h(
          'a',
          {
            href: '#/new',
            class: 'btn btn-primary btn-sm btn-square ml-auto',
            'aria-label': 'New link',
          },
          icon('plus'),
        ),
      ),
      slot,
      appFooter(me),
    ),
    h(
      'div',
      { class: 'drawer-side z-40' },
      h('label', { for: 'nav', class: 'drawer-overlay', 'aria-label': 'Close menu' }),
      h(
        'aside',
        { class: 'bg-base-100 border-r border-base-300 w-64 min-h-full flex flex-col' },
        h('div', { class: 'px-5 py-5' }, brand(me.domain)),
        h(
          'div',
          { class: 'px-3' },
          h(
            'a',
            { href: '#/new', class: 'btn btn-primary btn-sm w-full' },
            icon('plus'),
            'New link',
          ),
        ),
        menu,
        h('div', { class: 'mt-auto border-t border-base-300 p-3' }, userMenu(me)),
      ),
    ),
  )
  page.replaceChildren(shell)
  markActive(menu)
  const onHashChange = (): void => {
    if (!shell.isConnected) {
      window.removeEventListener('hashchange', onHashChange)
      return
    }
    markActive(menu)
    toggle.checked = false
  }
  window.addEventListener('hashchange', onHashChange)
  return slot
}

export interface Headline {
  ink: string
  sunset?: string
}

function signedInChip(me: Me): HTMLElement {
  return h(
    'div',
    { class: 'who' },
    h('span', { class: 'who-avatar', 'aria-hidden': 'true' }, me.email.charAt(0).toUpperCase()),
    h('span', { class: 'truncate min-w-0' }, me.email),
    signOutButton('who-signout'),
  )
}

export function centredPage(
  page: HTMLElement,
  opts: {
    me?: Me
    domain?: string
    headline: Headline
    calm?: boolean
    pill?: string
    about?: boolean
  },
): HTMLElement {
  const domain = opts.me?.domain ?? opts.domain ?? document.title
  const title = h(
    'h1',
    { class: 'prelude-title' },
    h('span', { class: 'ink-text' }, opts.headline.ink),
  )
  if (opts.headline.sunset)
    title.append(h('br'), h('span', { class: 'sunset-text' }, opts.headline.sunset))
  const body = h('div', { class: 'w-full flex flex-col items-center gap-4' })
  const site = `https://${domain}`
  const links = h(
    'p',
    { class: 'text-xs text-base-content/60' },
    h('a', { href: `${site}/privacy`, class: 'link link-hover' }, 'Privacy'),
    ' · ',
    h('a', { href: `${site}/terms`, class: 'link link-hover' }, 'Terms'),
  )
  if (opts.about)
    links.append(
      ' · ',
      h('a', { href: `${site}/`, class: 'link link-hover' }, `What is ${domain}?`),
    )
  const column = h(
    'div',
    { class: 'w-full max-w-md flex flex-col items-center text-center gap-4' },
    opts.me ? signedInChip(opts.me) : brand(domain),
  )
  if (opts.pill) column.append(h('span', { class: 'pill' }, opts.pill))
  column.append(title, body, links)
  page.replaceChildren(
    h(
      'div',
      {
        class: `prelude content-top${opts.calm ? ' calm' : ''} min-h-screen grid place-items-center px-4 py-10`,
      },
      column,
    ),
  )
  return body
}
