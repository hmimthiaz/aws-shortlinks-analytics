import { api } from './api.js'
import { renderBlocklist } from './blocklist-view.js'
import { clear, h } from './dom.js'
import { renderEditLink, renderNewLink } from './link-form-view.js'
import { renderLinks } from './links-view.js'
import { parseRoute } from './route.js'
import { renderStats } from './stats-view.js'

const app = document.getElementById('app')
let viewSlot: HTMLElement | undefined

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

async function render(view: HTMLElement, root: HTMLElement): Promise<void> {
  const onSignedOut = (): void => {
    if (view.isConnected) void boot(root)
  }
  const route = parseRoute(location.hash)
  switch (route.name) {
    case 'list':
      await renderLinks(view, onSignedOut)
      break
    case 'new':
      await renderNewLink(view, onSignedOut)
      break
    case 'blocklist':
      await renderBlocklist(view, onSignedOut)
      break
    case 'edit':
      await renderEditLink(view, onSignedOut, route.code)
      break
    case 'stats':
      await renderStats(view, onSignedOut, route.code)
      break
  }
}

function showRoute(root: HTMLElement): void {
  if (!viewSlot) return
  const view = h('div')
  viewSlot.replaceChildren(view)
  void render(view, root)
}

async function boot(root: HTMLElement): Promise<void> {
  viewSlot = undefined
  const page = h('div')
  root.replaceChildren(page)
  const res = await api('/api/me')
  if (!page.isConnected) return
  const email = field(res.body, 'email')
  const emailText = typeof email === 'string' ? email : ''
  if (res.status === 200) {
    viewSlot = h('div')
    page.append(h('p', {}, `Signed in as ${emailText}`), ...signOutControls(), viewSlot)
    showRoute(root)
  } else if (res.status === 403 && field(res.body, 'error') === 'not_approved') {
    page.append(h('h1', {}, 'Not approved yet'), h('p', {}, emailText))
    const googleSub = field(res.body, 'googleSub')
    if (typeof googleSub === 'string' && /^\d+$/.test(googleSub)) {
      page.append(
        h(
          'p',
          {},
          `Your Google account ID is ${googleSub}: add it to deploy.json as adminGoogleSub and deploy again.`,
        ),
      )
    }
    page.append(...signOutControls())
  } else if (res.status === 0 || res.status >= 500) {
    page.append(h('p', {}, 'Temporarily unavailable. Reload in a minute.'))
  } else {
    if (location.search.includes('signin=failed')) {
      page.append(h('p', {}, 'Sign-in failed. Try again.'))
    }
    page.append(h('a', { href: '/api/auth/login' }, 'Sign in with Google'))
  }
}

if (app) {
  window.addEventListener('hashchange', () => {
    showRoute(app)
  })
  void boot(app)
}
