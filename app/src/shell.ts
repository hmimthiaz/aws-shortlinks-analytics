import { api } from './api.js'
import { avatar, personLabel } from './avatar.js'
import { h } from './dom.js'
import type { Me } from './me.js'
import { busy } from './ui/busy.js'
import { icon, type IconName } from './ui/icons.js'
import { applyAppearance, readAppearance, saveAppearance, type Appearance } from './ui/theme.js'
import { toast } from './ui/toast.js'

const SECTIONS = ['#/admin/members', '#/blocklist', '#/admin/requests']

export function navActive(hash: string, href: string): boolean {
  const path = hash.split('?')[0] ?? ''
  if (href === '#/') {
    return ['', '#', '#/', '#/deleted'].includes(path) || path.startsWith('#/links/')
  }
  if (SECTIONS.includes(href)) return path === href || path.startsWith(`${href}/`)
  return path === href
}

function signOutButton(className: string): HTMLButtonElement {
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
    { href: '#/', class: 'flex items-center gap-2 font-semibold' },
    h('span', { class: 'bg-primary text-primary-content rounded-md p-1.5' }, icon('link-2')),
    domain,
  )
}

function navItem(href: string, name: IconName, label: string, extra?: Node): HTMLElement {
  const link = h('a', { href }, icon(name), label)
  if (extra) link.append(extra)
  return h('li', {}, link)
}

function navMenu(me: Me): HTMLElement {
  const items = [navItem('#/', 'list', 'My links'), navItem('#/invites', 'mail-plus', 'Invites')]
  if (me.isAdmin) {
    const pending = me.pendingRequests ?? 0
    const badge =
      pending > 0
        ? h('span', { class: 'badge badge-sm badge-primary ml-auto' }, String(pending))
        : undefined
    items.push(
      h('li', { class: 'menu-title' }, 'Admin'),
      navItem('#/admin/links', 'globe', 'All links'),
      navItem('#/admin/requests', 'inbox', 'Requests', badge),
      navItem('#/admin/members', 'users', 'Members'),
      navItem('#/admin/blocks', 'user-x', 'Blocked people'),
      navItem('#/blocklist', 'shield-ban', 'Blocklist'),
    )
  }
  return h('ul', { class: 'menu w-full flex-1' }, ...items)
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
        choice.label,
      ) as HTMLButtonElement,
  )
  const mark = (current: Appearance): void => {
    APPEARANCES.forEach((choice, i) => {
      const chosen = choice.value === current
      buttons[i]!.setAttribute('class', `btn btn-xs flex-1 ${chosen ? 'btn-primary' : 'btn-ghost'}`)
      buttons[i]!.setAttribute('aria-checked', String(chosen))
    })
  }
  APPEARANCES.forEach((choice, i) => {
    buttons[i]!.addEventListener('click', () => {
      saveAppearance(localStorage, choice.value)
      applyAppearance(document.documentElement, choice.value)
      mark(choice.value)
    })
  })
  mark(readAppearance(localStorage))
  return h(
    'div',
    { class: 'flex flex-col items-stretch gap-1 hover:bg-transparent cursor-default' },
    h('span', { class: 'text-xs opacity-60', id: 'appearance-label' }, 'Appearance'),
    h(
      'div',
      { role: 'radiogroup', 'aria-labelledby': 'appearance-label', class: 'flex gap-1' },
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
      { tabindex: '0', role: 'button', class: 'btn btn-ghost w-full justify-start h-auto py-2' },
      avatar(me, 'sm'),
      h(
        'span',
        { class: 'flex-1 min-w-0 text-left' },
        h('span', { class: 'block truncate text-sm' }, personLabel(me)),
        h('span', { class: 'block text-xs opacity-60' }, me.isAdmin ? 'Admin' : 'Member'),
      ),
      icon('chevrons-up-down'),
    ),
    h(
      'ul',
      {
        tabindex: '0',
        class:
          'dropdown-content menu bg-base-100 rounded-box border border-base-300 w-full shadow mb-2 z-50',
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

export function renderShell(page: HTMLElement, me: Me): HTMLElement {
  const toggle = h('input', {
    id: 'nav',
    type: 'checkbox',
    class: 'drawer-toggle',
  }) as HTMLInputElement
  const slot = h('main', { class: 'flex-1 p-4 md:p-8 max-w-6xl w-full mx-auto' })
  const menu = navMenu(me)
  const shell = h(
    'div',
    { class: 'drawer lg:drawer-open' },
    toggle,
    h(
      'div',
      { class: 'drawer-content flex flex-col min-h-screen' },
      h(
        'div',
        { class: 'navbar bg-base-100 border-b border-base-300 gap-2 lg:hidden' },
        h(
          'label',
          { for: 'nav', class: 'btn btn-ghost btn-sm btn-square', 'aria-label': 'Open menu' },
          icon('menu'),
        ),
        h('a', { href: '#/', class: 'font-semibold' }, me.domain),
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
    ),
    h(
      'div',
      { class: 'drawer-side z-40' },
      h('label', { for: 'nav', class: 'drawer-overlay', 'aria-label': 'Close menu' }),
      h(
        'aside',
        { class: 'bg-base-100 border-r border-base-300 w-64 min-h-full flex flex-col' },
        h('div', { class: 'p-4' }, brand(me.domain)),
        h(
          'div',
          { class: 'px-4' },
          h(
            'a',
            { href: '#/new', class: 'btn btn-primary btn-sm w-full' },
            icon('plus'),
            'New link',
          ),
        ),
        menu,
        h('div', { class: 'p-2' }, userMenu(me)),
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

export function centredPage(page: HTMLElement, me?: Me, signedIn = me !== undefined): HTMLElement {
  const domain = me?.domain ?? document.title
  const body = h('div', { class: 'card-body gap-4' })
  const column = h(
    'div',
    { class: 'w-full max-w-md flex flex-col items-center gap-4' },
    brand(domain),
    h('div', { class: 'card bg-base-100 border border-base-300 w-full max-w-md' }, body),
  )
  if (signedIn) {
    const signOut = signOutButton('link')
    column.append(
      h(
        'p',
        { class: 'text-sm opacity-70' },
        ...(me ? [`Signed in as ${me.email} · `] : []),
        signOut,
      ),
    )
  }
  column.append(
    h(
      'p',
      { class: 'text-xs opacity-60' },
      h('a', { href: `https://${domain}/privacy`, class: 'link' }, 'Privacy'),
      ' · ',
      h('a', { href: `https://${domain}/terms`, class: 'link' }, 'Terms'),
    ),
  )
  page.replaceChildren(h('div', { class: 'min-h-screen grid place-items-center p-4' }, column))
  return body
}
