import { h } from '../dom.js'

export interface DialogHandle {
  el: HTMLDialogElement
  close(): void
}

const FIRST_FIELD = 'input:not([disabled]), textarea:not([disabled]), select:not([disabled])'

export function openDialog(
  content: Node[],
  options: { wide?: boolean; onClose?: () => void } = {},
): DialogHandle {
  const opener = document.activeElement as HTMLElement | null
  const box = h('div', { class: `modal-box ${options.wide ? 'max-w-lg' : 'max-w-md'}` }, ...content)
  const backdrop = h(
    'form',
    { method: 'dialog', class: 'modal-backdrop' },
    h('button', {}, 'close'),
  )
  const el = h('dialog', { class: 'modal' }, box, backdrop) as HTMLDialogElement
  el.addEventListener('close', () => {
    el.remove()
    options.onClose?.()
    if (opener?.isConnected) opener.focus()
  })
  document.body.append(el)
  el.showModal()
  const initial =
    el.querySelector<HTMLElement>('[autofocus]') ??
    el.querySelector<HTMLElement>(FIRST_FIELD) ??
    el.querySelector<HTMLElement>('[data-cancel]')
  initial?.focus()
  return { el, close: () => el.close() }
}
