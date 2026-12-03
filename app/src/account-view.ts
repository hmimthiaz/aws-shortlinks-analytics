import { api } from './api.js'
import { avatar } from './avatar.js'
import { clear, h } from './dom.js'
import { errorText } from './format.js'
import type { ViewContext } from './view.js'

export function renderAccount(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  clear(root)
  const alert = h('p', { role: 'alert' })
  root.append(
    h('h1', {}, 'Account'),
    h(
      'p',
      {},
      avatar(me, 'md'),
      ' ',
      ...(me.name === undefined ? [] : [`${me.name} · `]),
      `Signed in as ${me.email}`,
    ),
    alert,
  )
  if (me.isAdmin) return Promise.resolve()
  const remove = h('button', { type: 'button' }, 'Delete my account') as HTMLButtonElement
  remove.addEventListener('click', () => {
    const sure = confirm(
      'Delete your account? Your links stop working and your open invites are closed. You can restore it for a while by signing in again.',
    )
    if (!sure) return
    void (async () => {
      clear(alert)
      remove.disabled = true
      const res = await api('/api/account', { method: 'DELETE' })
      remove.disabled = false
      if (res.status === 200 || res.status === 401) {
        onSignedOut()
        return
      }
      alert.textContent = errorText(res.body)
    })()
  })
  root.append(h('p', {}, remove))
  return Promise.resolve()
}
