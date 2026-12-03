import { api } from './api.js'
import { avatar } from './avatar.js'
import { clear, h } from './dom.js'
import { errorText, formatDate } from './format.js'
import { busy } from './ui/busy.js'
import { confirmDialog } from './ui/confirm.js'
import { openDialog } from './ui/dialog.js'
import { applyServerError, checkAll, field, formAlert } from './ui/field.js'
import { icon, type IconName } from './ui/icons.js'
import { mountList } from './ui/list.js'
import { pageHeader } from './ui/page.js'
import { blockValueError, shortReasonError } from './ui/rules.js'
import { emptyState, row } from './ui/rows.js'
import { toast } from './ui/toast.js'
import type { ViewContext } from './view.js'
import { memberSettings } from './me.js'

type BlockKind = 'sub' | 'email'

interface BlockItem {
  kind: BlockKind
  googleSub?: string
  emailNorm?: string
  reason?: string
  createdAt: string
  name?: string
  picture?: string
}

const KIND_TEXT: Record<BlockKind, { label: string; help: string; placeholder: string }> = {
  email: {
    label: 'Email',
    help: 'Their Google sign-in email.',
    placeholder: 'someone@gmail.com',
  },
  sub: {
    label: 'Google ID',
    help: 'The numeric ID shown under their email, e.g. 1082334…',
    placeholder: '108233412345678901234',
  },
}

const BTN_PRIMARY = 'btn btn-primary btn-sm'

function blockValue(item: BlockItem): string {
  return (item.kind === 'email' ? item.emailNorm : item.googleSub) ?? ''
}

function linkedText(item: BlockItem): Node | string | undefined {
  const other = item.kind === 'email' ? item.googleSub : item.emailNorm
  if (!other) return undefined
  if (item.kind === 'sub') return other
  return h(
    'span',
    {},
    'linked ID ',
    h('span', { class: 'mono' }, `${other.slice(0, 4)}…${other.slice(-4)}`),
  )
}

function blockButton(label: string, onOpen: () => void, iconOnlyOnPhone: boolean): HTMLElement {
  const text = iconOnlyOnPhone ? h('span', { class: 'hidden sm:inline' }, label) : label
  const button = h(
    'button',
    { type: 'button', class: BTN_PRIMARY, 'aria-label': label },
    icon('user-x'),
    text,
  )
  button.addEventListener('click', onOpen)
  return button
}

function openBlockDialog(onDone: () => void, onSignedOut: () => void): void {
  let kind: BlockKind = 'email'
  const radios = (['email', 'sub'] as const).map((value) => {
    const input = h('input', {
      class: 'join-item btn btn-sm flex-1',
      type: 'radio',
      name: 'block-kind',
      value,
      'aria-label': KIND_TEXT[value].label,
    }) as HTMLInputElement
    input.checked = value === kind
    return input
  })
  const value = field({
    id: 'block-value',
    label: KIND_TEXT.email.label,
    help: KIND_TEXT.email.help,
    control: h('input', {
      class: 'input w-full',
      autocomplete: 'off',
      placeholder: KIND_TEXT.email.placeholder,
    }) as HTMLInputElement,
    validate: (v) => blockValueError(kind, v),
  })
  const reason = field({
    id: 'block-reason',
    label: 'Reason',
    optional: true,
    help: 'Only admins see this.',
    counter: 500,
    control: h('input', { class: 'input w-full', maxlength: '500' }) as HTMLInputElement,
    validate: (v) => shortReasonError(v, false),
  })
  const segmented = h(
    'div',
    { class: 'join w-full', role: 'radiogroup', 'aria-label': 'Block by' },
    ...radios,
  )
  segmented.addEventListener('change', () => {
    kind = radios.find((r) => r.checked)?.value === 'sub' ? 'sub' : 'email'
    const text = KIND_TEXT[kind]
    value.root.querySelector('legend')!.firstChild!.textContent = text.label
    value.root.querySelector('.field-hint')!.textContent = text.help
    value.control.setAttribute('placeholder', text.placeholder)
    value.clearError()
  })

  const alert = formAlert()
  const cancel = h('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, 'Cancel')
  const submit = h(
    'button',
    { type: 'submit', class: 'btn btn-warning btn-sm' },
    icon('user-x'),
    'Block',
  ) as HTMLButtonElement
  const form = h(
    'form',
    { class: 'mt-2', novalidate: '' },
    h(
      'fieldset',
      { class: 'fieldset' },
      h('legend', { class: 'fieldset-legend text-sm font-medium pb-1' }, 'Block by'),
      segmented,
    ),
    value.root,
    reason.root,
    alert.el,
    h('div', { class: 'modal-action' }, cancel, submit),
  )
  const dialog = openDialog([
    h('h3', { class: 'font-semibold text-base' }, 'Block someone'),
    h(
      'p',
      { class: 'text-base-content/60 text-xs mt-1' },
      'They can’t sign in or ask to join. If they’re a member, their links stop working.',
    ),
    form,
  ])
  cancel.addEventListener('click', () => dialog.close())
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    alert.clear()
    if (!checkAll([value, reason])) return
    const body: Record<string, string> = {
      [kind === 'email' ? 'email' : 'googleSub']: value.control.value.trim(),
    }
    const why = reason.control.value.trim()
    if (why) body.reason = why
    void (async () => {
      const restore = busy(submit, 'Blocking…')
      const res = await api('/api/admin/blocks', { method: 'POST', body })
      if (res.status === 401) {
        onSignedOut()
        return
      }
      if (res.status === 200 || res.status === 201) {
        dialog.close()
        toast('Blocked')
        onDone()
        return
      }
      restore()
      if (
        applyServerError(res.body, {
          already_blocked: { field: value, text: 'Already blocked.' },
          invalid_request: { field: value, text: errorText(res.body) },
        })
      )
        return
      alert.show(errorText(res.body))
    })()
  })
}

function unblock(item: BlockItem, reload: () => void, onSignedOut: () => void): void {
  const target = blockValue(item)
  confirmDialog({
    title: `Unblock ${target}?`,
    body: 'They can sign in or ask to join again.',
    confirmLabel: 'Unblock',
    danger: false,
    onConfirm: async () => {
      const res = await api(`/api/admin/blocks/${item.kind}/${encodeURIComponent(target)}`, {
        method: 'DELETE',
      })
      if (res.status === 401) {
        onSignedOut()
        return undefined
      }
      if (res.status === 404) {
        toast('Already unblocked.')
        reload()
        return undefined
      }
      if (res.status !== 200) return errorText(res.body)
      toast('Block removed')
      reload()
      return undefined
    },
  })
}

function lead(item: BlockItem): Node {
  if (item.name !== undefined || item.picture !== undefined)
    return avatar({ email: blockValue(item), name: item.name, picture: item.picture }, 'sm')
  const name: IconName = item.kind === 'email' ? 'mail' : 'hash'
  return h(
    'div',
    { class: 'size-9 rounded-full bg-base-200 grid place-items-center text-base-content/70' },
    icon(name),
  )
}

export function renderAdminBlocks(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { timeZone } = memberSettings(ctx.me)
  const { onSignedOut } = ctx
  clear(root)
  const listRoot = h('div')
  const mount = (): void => {
    mountList<BlockItem>(listRoot, {
      endpoint: '/api/admin/blocks',
      searchPlaceholder: 'Search email, Google ID or reason',
      filter: {
        param: 'kind',
        label: 'Email and Google ID',
        options: [
          ['email', 'Email only'],
          ['sub', 'Google ID only'],
        ],
      },
      noun: ['block', 'blocks'],
      renderRow: (item, reload) =>
        row({
          lead: lead(item),
          title: [
            h(
              'span',
              { class: item.kind === 'sub' ? 'font-medium truncate mono' : 'font-medium truncate' },
              blockValue(item),
            ),
            ...(item.name === undefined
              ? []
              : [h('span', { class: 'text-base-content/60' }, item.name)]),
          ],
          meta: [
            item.kind === 'email' ? 'Email' : 'Google ID',
            linkedText(item),
            item.reason,
            `since ${formatDate(item.createdAt, timeZone)}`,
          ],
          actions: [
            (() => {
              const button = h(
                'button',
                { type: 'button', class: 'btn btn-sm btn-ghost' },
                icon('undo-2'),
                'Unblock',
              )
              button.addEventListener('click', () => unblock(item, reload, onSignedOut))
              return button
            })(),
          ],
        }),
      empty: () =>
        emptyState(
          'shield-check',
          'Nobody is blocked',
          'People you block appear here.',
          blockButton('Block someone', open, false),
        ),
      onSignedOut,
    })
  }
  function open(): void {
    openBlockDialog(mount, onSignedOut)
  }
  root.append(
    pageHeader({
      title: 'Blocked people',
      description: 'People who can’t sign in or ask to join.',
      actions: [blockButton('Block someone', open, true)],
    }),
    listRoot,
  )
  mount()
  return Promise.resolve()
}
