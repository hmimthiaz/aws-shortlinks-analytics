import { renderAccount } from './account-view.js'
import { renderAdminBlocks } from './admin-blocks-view.js'
import { renderAdminLinks } from './admin-links-view.js'
import { renderAdminMember } from './admin-member-view.js'
import { renderAdminMembers } from './admin-members-view.js'
import { renderAdminRequests } from './admin-requests-view.js'
import { api } from './api.js'
import { avatar, personLabel } from './avatar.js'
import { renderBlocklist } from './blocklist-view.js'
import { clear, h } from './dom.js'
import { errorText } from './format.js'
import { captureInvite, clearInvite, pendingInvite, shouldAccept } from './invite-capture.js'
import { renderInvites } from './invites-view.js'
import { renderEditLink, renderNewLink } from './link-form-view.js'
import { renderLinks } from './links-view.js'
import { parseMe, type Me } from './me.js'
import { parseRoute } from './route.js'
import { renderState } from './state-view.js'
import { renderStats } from './stats-view.js'

const app = document.getElementById('app')
let viewSlot: HTMLElement | undefined
let currentMe: Me | undefined

function field(body: unknown, name: string): unknown {
  return typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)[name]
    : undefined
}

function signOutControls(): HTMLElement[] {
  const alert = h('p', { role: 'alert' })
  const button = h('button', { type: 'button' }, 'Sign out') as HTMLButtonElement
  button.addEventListener('click', () => {
    void (async () => {
      clear(alert)
      button.disabled = true
      const res = await api('/api/auth/logout', { method: 'POST' })
      button.disabled = false
      const logoutUrl = field(res.body, 'logoutUrl')
      if (typeof logoutUrl === 'string') {
        location.assign(logoutUrl)
        return
      }
      alert.textContent = 'Sign-out failed. Try again.'
    })()
  })
  return [button, alert]
}

async function render(view: HTMLElement, root: HTMLElement, me: Me): Promise<void> {
  const onSignedOut = (): void => {
    if (view.isConnected) void boot(root)
  }
  const route = parseRoute(location.hash)
  if (route.name.startsWith('admin') && !me.isAdmin) {
    await renderLinks(view, onSignedOut)
    return
  }
  switch (route.name) {
    case 'list':
      await renderLinks(view, onSignedOut)
      break
    case 'deleted':
      await renderLinks(view, onSignedOut)
      break
    case 'new':
      await renderNewLink(view, me, onSignedOut)
      break
    case 'blocklist':
      await renderBlocklist(view, onSignedOut)
      break
    case 'invites':
      await renderInvites(view, me, onSignedOut)
      break
    case 'account':
      await renderAccount(view, me, onSignedOut)
      break
    case 'edit':
      await renderEditLink(view, me, onSignedOut, route.code)
      break
    case 'stats':
      await renderStats(view, onSignedOut, route.code)
      break
    case 'adminLinks':
      await renderAdminLinks(view, onSignedOut)
      break
    case 'adminRequests':
      await renderAdminRequests(view, onSignedOut, route.state)
      break
    case 'adminMembers':
      await renderAdminMembers(view, onSignedOut, route.status)
      break
    case 'adminMember':
      await renderAdminMember(view, onSignedOut, route.sub)
      break
    case 'adminBlocks':
      await renderAdminBlocks(view, onSignedOut)
      break
  }
}

function showRoute(root: HTMLElement): void {
  if (!viewSlot || !currentMe) return
  const view = h('div')
  viewSlot.replaceChildren(view)
  void render(view, root, currentMe)
}

function memberNav(): HTMLElement {
  return h(
    'nav',
    {},
    h('a', { href: '#/' }, 'Links'),
    ' ',
    h('a', { href: '#/new' }, 'New link'),
    ' ',
    h('a', { href: '#/invites' }, 'Invites'),
    ' ',
    h('a', { href: '#/account' }, 'Account'),
  )
}

function adminNav(): HTMLElement {
  return h(
    'nav',
    {},
    h('a', { href: '#/admin/links' }, 'All links'),
    ' ',
    h('a', { href: '#/admin/requests' }, 'Requests'),
    ' ',
    h('a', { href: '#/admin/members' }, 'Members'),
    ' ',
    h('a', { href: '#/admin/blocks' }, 'Blocks'),
    ' ',
    h('a', { href: '#/blocklist' }, 'Blocklist'),
  )
}

function signedInHeader(me: Me): HTMLElement[] {
  return [h('p', {}, avatar(me, 'sm'), ' ', personLabel(me)), ...signOutControls()]
}

function unavailable(page: HTMLElement): void {
  page.append(h('p', {}, 'Temporarily unavailable. Reload in a minute.'))
}

function showSignIn(page: HTMLElement, invited: boolean): void {
  if (location.search.includes('signin=failed')) {
    page.append(h('p', {}, 'Sign-in failed. Try again.'))
  }
  if (invited) {
    page.append(
      h('p', {}, "You've been invited. Sign in with the Google account for the invited address."),
    )
  }
  page.append(h('a', { href: '/api/auth/login' }, 'Sign in with Google'))
}

async function acceptInvite(
  token: string,
): Promise<{ reboot: boolean; notice?: string; keep?: boolean }> {
  const res = await api('/api/invites/accept', { method: 'POST', body: { token } })
  const code = field(res.body, 'error')
  if (res.status === 200) return { reboot: true }
  if (res.status === 409 && code === 'already_member') return { reboot: false }
  if (res.status === 409 && code === 'invite_invalid') {
    const message = field(res.body, 'message')
    return { reboot: false, notice: typeof message === 'string' ? message : 'Invalid invite.' }
  }
  return { reboot: false, notice: errorText(res.body), keep: true }
}

async function boot(root: HTMLElement): Promise<void> {
  viewSlot = undefined
  currentMe = undefined
  const page = h('div')
  root.replaceChildren(page)
  if (captureInvite(location.hash, window.sessionStorage)) history.replaceState(null, '', '/#/')
  const res = await api('/api/me')
  if (!page.isConnected) return
  const invite = pendingInvite(window.sessionStorage)
  if (res.status === 403 && field(res.body, 'error') === 'not_approved') {
    page.append(h('p', {}, 'Your sign-in has no Google account ID. Sign out and sign in again.'))
    page.append(...signOutControls())
    return
  }
  if (res.status === 0 || res.status >= 500) {
    unavailable(page)
    return
  }
  const me = res.status === 200 ? parseMe(res.body) : undefined
  if (!me) {
    showSignIn(page, invite !== undefined)
    return
  }
  let notice: string | undefined
  if (invite) {
    if (shouldAccept(me)) {
      const result = await acceptInvite(invite)
      if (!page.isConnected) return
      if (!result.keep) clearInvite(window.sessionStorage)
      if (result.reboot) {
        void boot(root)
        return
      }
      notice = result.notice
    } else {
      clearInvite(window.sessionStorage)
    }
  }
  if (me.state === 'member') {
    viewSlot = h('div')
    currentMe = me
    page.append(...signedInHeader(me), memberNav(), ...(me.isAdmin ? [adminNav()] : []), viewSlot)
    showRoute(root)
    return
  }
  const view = h('div')
  if (notice) view.append(h('p', { role: 'alert' }, notice))
  page.append(...signedInHeader(me), view)
  renderState(view, me, () => {
    void boot(root)
  })
}

if (app) {
  window.addEventListener('hashchange', () => {
    showRoute(app)
  })
  void boot(app)
}
