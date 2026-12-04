import { api } from './api.js'
import { avatar, personLabel } from './avatar.js'
import { clear, h } from './dom.js'
import { errorText, formatDate } from './format.js'
import { confirmDialog } from './ui/confirm.js'
import { icon } from './ui/icons.js'
import { pageHeader } from './ui/page.js'
import type { ViewContext } from './view.js'
import { memberSettings } from './me.js'

export function renderAccount(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  const days = memberSettings(me).deletedAccountRecoveryDays
  clear(root)
  root.append(pageHeader({ title: 'Account', description: 'Your sign-in and account settings.' }))

  const who = h('div', {}, h('div', { class: 'font-semibold' }, personLabel(me)))
  if (me.name !== undefined && me.name !== '')
    who.append(h('div', { class: 'text-base-content/60 text-xs' }, me.email))
  who.append(
    h(
      'div',
      { class: 'text-base-content/60 text-xs flex items-center gap-1' },
      icon('badge-check'),
      `Signed in with Google · ${me.isAdmin ? 'Admin' : 'Member'}`,
    ),
  )
  if (me.joinedAt !== undefined)
    who.append(
      h(
        'div',
        { class: 'text-base-content/60 text-xs' },
        `Member since ${formatDate(me.joinedAt, memberSettings(me).timeZone)}`,
      ),
    )
  root.append(
    h(
      'div',
      { class: 'card bg-base-100 border border-base-300 mb-6' },
      h('div', { class: 'card-body flex-row items-center gap-4' }, avatar(me, 'md'), who),
    ),
  )

  if (me.isAdmin) {
    root.append(
      h(
        'div',
        { role: 'alert', class: 'alert alert-soft' },
        icon('info'),
        h(
          'span',
          {},
          'The admin account can’t be deleted from here. It’s set in the deployment config.',
        ),
      ),
    )
    return Promise.resolve()
  }

  const remove = h(
    'button',
    { type: 'button', class: 'btn btn-error btn-sm btn-outline' },
    icon('trash-2'),
    'Delete my account',
  )
  remove.addEventListener('click', () => {
    confirmDialog({
      title: 'Delete your account?',
      body: `All your links stop working right away and open invites are closed. Sign in within ${days} days to restore it.`,
      confirmLabel: 'Delete my account',
      danger: true,
      typeToConfirm: 'delete',
      onConfirm: async () => {
        const res = await api('/api/account', { method: 'DELETE' })
        if (res.status === 200 || res.status === 401) {
          onSignedOut()
          return undefined
        }
        return errorText(res.body)
      },
    })
  })
  root.append(
    h(
      'div',
      { class: 'card bg-base-100 border border-error/30' },
      h(
        'div',
        { class: 'card-body' },
        h('h2', { class: 'font-semibold text-error' }, 'Delete account'),
        h(
          'p',
          { class: 'text-base-content/70' },
          `Your links stop working and your open invites are closed. You have ${days} days to change your mind by signing in again; after that it’s permanent.`,
        ),
        h('div', { class: 'card-actions justify-end' }, remove),
      ),
    ),
  )
  return Promise.resolve()
}
