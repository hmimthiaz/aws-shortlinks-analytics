import { api } from './api.js'
import { h } from './dom.js'
import { errorText } from './format.js'
import type { Me } from './me.js'
import { centredPage } from './shell.js'
import { busy } from './ui/busy.js'

const EXPIRED = 'This request has expired. Go back to your app and connect again.'
const LOCAL_HOSTS = ['localhost', '127.0.0.1']

export function clientOrigin(domain: string): string {
  return LOCAL_HOSTS.includes(domain) ? 'On this computer' : `From ${domain}`
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function field(body: unknown, name: string): unknown {
  return typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)[name]
    : undefined
}

function showMessage(page: HTMLElement, me: Me, headline: string, message?: string): void {
  const body = centredPage(page, { me, headline: { ink: headline }, calm: true })
  if (message) body.append(h('p', { class: 'lead' }, message))
  body.append(h('a', { href: '/', class: 'btn btn-primary w-full' }, 'Go to your links'))
}

export async function renderConnect(page: HTMLElement, requestId: string, me: Me): Promise<void> {
  if (me.state !== 'member') {
    showMessage(page, me, 'Only members can connect apps.')
    return
  }
  const res = requestId ? await api(`/api/connect/${encodeURIComponent(requestId)}`) : undefined
  if (!page.isConnected) return
  if (!res || res.status !== 200) {
    const message = res && res.status !== 404 ? errorText(res.body) : EXPIRED
    showMessage(page, me, 'Connect an app', message)
    return
  }
  const clientName = text(field(res.body, 'clientName'))
  const clientDomain = text(field(res.body, 'clientDomain'))
  const body = centredPage(page, {
    me,
    headline: { ink: `${clientName} wants to manage your ${me.domain} links` },
  })
  const status = h('p', { class: 'text-sm text-error', role: 'alert' })
  const allow = h('button', { type: 'button', class: 'btn btn-primary w-full' }, 'Allow')
  const deny = h('button', { type: 'button', class: 'btn btn-ghost w-full' }, 'Deny')
  const decide = async (approve: boolean, clicked: HTMLElement): Promise<void> => {
    const buttons = [allow, deny] as HTMLButtonElement[]
    const other = (clicked === allow ? deny : allow) as HTMLButtonElement
    const done = busy(clicked as HTMLButtonElement, approve ? 'Allowing' : 'Denying')
    other.disabled = true
    status.textContent = ''
    const result = await api(`/api/connect/${encodeURIComponent(requestId)}`, {
      method: 'POST',
      body: { approve },
    })
    const redirectTo = field(result.body, 'redirectTo')
    if (result.status === 200 && typeof redirectTo === 'string') {
      location.assign(redirectTo)
      return
    }
    done()
    for (const button of buttons) button.disabled = false
    const message = field(result.body, 'message')
    status.textContent =
      result.status === 409 && typeof message === 'string' ? message : errorText(result.body)
  }
  allow.addEventListener('click', () => void decide(true, allow))
  deny.addEventListener('click', () => void decide(false, deny))
  body.append(
    h('p', { class: 'lead' }, clientOrigin(clientDomain)),
    h(
      'p',
      {},
      'It can: create links; list and look up your links; change, pause, delete and restore them; see the last 7 days of clicks; make QR codes.',
    ),
    h('p', {}, "It can't see other people's links or do admin work."),
    h('p', { class: 'text-sm text-base-content/60' }, `Signed in as ${me.email}`),
    status,
    h('div', { class: 'w-full flex flex-col gap-2' }, allow, deny),
  )
}
