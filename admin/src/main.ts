import { api } from './api.js'
import { clear, h } from './dom.js'
import { renderEditLink, renderNewLink } from './link-form-view.js'
import { renderLinks } from './links-view.js'
import { parseRoute } from './route.js'
import { renderStats } from './stats-view.js'

const app = document.getElementById('app')

function signOutButton(): HTMLElement {
  const button = h('button', { type: 'button' }, 'Sign out')
  button.addEventListener('click', () => {
    void signOut()
  })
  return button
}

async function signOut(): Promise<void> {
  const res = await api('/api/auth/logout', { method: 'POST' })
  const body = res.body as { logoutUrl?: unknown } | undefined
  if (typeof body?.logoutUrl === 'string') location.assign(body.logoutUrl)
}

function field(body: unknown, name: string): unknown {
  return typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)[name]
    : undefined
}

async function render(view: HTMLElement, root: HTMLElement): Promise<void> {
  const onSignedOut = (): void => {
    void boot(root)
  }
  const route = parseRoute(location.hash)
  switch (route.name) {
    case 'list':
      await renderLinks(view, onSignedOut)
      break
    case 'new':
      await renderNewLink(view, onSignedOut)
      break
    case 'edit':
      await renderEditLink(view, onSignedOut, route.code)
      break
    case 'stats':
      await renderStats(view, onSignedOut, route.code)
      break
  }
}

async function boot(root: HTMLElement): Promise<void> {
  clear(root)
  const res = await api('/api/me')
  const email = field(res.body, 'email')
  const emailText = typeof email === 'string' ? email : ''
  if (res.status === 200) {
    root.append(h('p', {}, `Signed in as ${emailText}`), signOutButton())
    const view = h('div')
    root.append(view)
    const show = (): void => {
      void render(view, root)
    }
    window.addEventListener('hashchange', show)
    show()
  } else if (res.status === 403 && field(res.body, 'error') === 'not_approved') {
    root.append(h('h1', {}, 'Not approved yet'), h('p', {}, emailText))
    const googleSub = field(res.body, 'googleSub')
    if (typeof googleSub === 'string' && /^\d+$/.test(googleSub)) {
      root.append(
        h(
          'p',
          {},
          `Your Google account ID is ${googleSub}: add it to deploy.json as adminGoogleSub and deploy again.`,
        ),
      )
    }
    root.append(signOutButton())
  } else if (res.status === 503) {
    root.append(h('p', {}, 'Temporarily unavailable. Reload in a minute.'))
  } else {
    if (location.search.includes('signin=failed')) {
      root.append(h('p', {}, 'Sign-in failed. Try again.'))
    }
    root.append(h('a', { href: '/api/auth/login' }, 'Sign in with Google'))
  }
}

if (app) void boot(app)
