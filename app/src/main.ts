import { renderAccount } from './account-view.js'
import { renderAdminBlocks } from './admin-blocks-view.js'
import { renderAdminLinks } from './admin-links-view.js'
import { renderAdminMember } from './admin-member-view.js'
import { renderAdminMembers } from './admin-members-view.js'
import { renderAdminMessages } from './admin-messages-view.js'
import { renderAdminRequests } from './admin-requests-view.js'
import { api } from './api.js'
import { renderBlocklist } from './blocklist-view.js'
import { h } from './dom.js'
import { errorText } from './format.js'
import { captureInvite, clearInvite, pendingInvite, shouldAccept } from './invite-capture.js'
import { renderInvites } from './invites-view.js'
import { renderEditLink, renderNewLink } from './link-form-view.js'
import { renderLinks } from './links-view.js'
import { parseMe, type Me } from './me.js'
import { parseRoute, type Route } from './route.js'
import { centredPage, renderShell } from './shell.js'
import { renderState } from './state-view.js'
import { renderStats } from './stats-view.js'
import { closeDialogs } from './ui/dialog.js'
import { applyAppearance, browserStorage, readAppearance } from './ui/theme.js'
import type { View } from './view.js'

const app = document.getElementById('app')
let viewSlot: HTMLElement | undefined
let currentMe: Me | undefined

function field(body: unknown, name: string): unknown {
  return typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)[name]
    : undefined
}

const VIEWS: Record<Route['name'], View> = {
  list: renderLinks,
  deleted: renderLinks,
  new: renderNewLink,
  blocklist: renderBlocklist,
  invites: renderInvites,
  account: renderAccount,
  edit: renderEditLink,
  stats: renderStats,
  adminLinks: renderAdminLinks,
  adminRequests: renderAdminRequests,
  adminMembers: renderAdminMembers,
  adminMember: renderAdminMember,
  adminBlocks: renderAdminBlocks,
  adminMessages: renderAdminMessages,
}

async function render(view: HTMLElement, root: HTMLElement, me: Me): Promise<void> {
  const onSignedOut = (): void => {
    if (view.isConnected) void boot(root)
  }
  const route = parseRoute(location.hash)
  const show = route.name.startsWith('admin') && !me.isAdmin ? renderLinks : VIEWS[route.name]
  await show(view, { me, route, onSignedOut })
}

function showRoute(root: HTMLElement): void {
  if (!viewSlot || !currentMe) return
  const view = h('div')
  viewSlot.replaceChildren(view)
  void render(view, root, currentMe)
}

function unavailable(page: HTMLElement): void {
  centredPage(page).append(h('p', {}, 'Temporarily unavailable. Reload in a minute.'))
}

function showSignIn(page: HTMLElement, invited: boolean): void {
  const body = centredPage(page)
  if (location.search.includes('signin=failed')) {
    body.append(h('p', { role: 'alert', class: 'text-error' }, 'Sign-in failed. Try again.'))
  }
  if (invited) {
    body.append(
      h('p', {}, "You've been invited. Sign in with the Google account for the invited address."),
    )
  }
  body.append(h('a', { href: '/api/auth/login', class: 'btn btn-primary' }, 'Sign in with Google'))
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
    centredPage(page, undefined, true).append(
      h('p', {}, 'Your sign-in has no Google account ID. Sign out and sign in again.'),
    )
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
    viewSlot = renderShell(page, me)
    currentMe = me
    showRoute(root)
    return
  }
  const view = centredPage(page, me)
  if (notice) view.append(h('p', { role: 'alert', class: 'alert alert-warning' }, notice))
  renderState(view, me, () => {
    void boot(root)
  })
}

applyAppearance(document.documentElement, readAppearance(browserStorage()))

if (app) {
  window.addEventListener('hashchange', () => {
    closeDialogs()
    showRoute(app)
  })
  void boot(app)
}
