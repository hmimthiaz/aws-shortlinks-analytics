import { h } from '../dom.js'

export interface DialogHandle {
  el: HTMLDialogElement
  close(): void
}

const FIRST_FIELD = 'input:not([disabled]), textarea:not([disabled]), select:not([disabled])'
let headingCount = 0
const openDialogs = new Map<HTMLDialogElement, (() => boolean) | undefined>()

function labelByHeading(el: HTMLDialogElement): void {
  const heading = el.querySelector<HTMLElement>('h2, h3')
  if (!heading) return
  if (!heading.id) heading.id = `dialog-heading-${++headingCount}`
  el.setAttribute('aria-labelledby', heading.id)
}

export function openDialog(
  content: Node[],
  options: { wide?: boolean; locked?: () => boolean; onClose?: () => void } = {},
): DialogHandle {
  const opener = document.activeElement as HTMLElement | null
  const box = h('div', { class: `modal-box ${options.wide ? 'max-w-lg' : 'max-w-md'}` }, ...content)
  const backdrop = h(
    'form',
    { method: 'dialog', class: 'modal-backdrop' },
    h('button', {}, 'close'),
  )
  const el = h('dialog', { class: 'modal' }, box, backdrop) as HTMLDialogElement
  labelByHeading(el)
  el.addEventListener('cancel', (event) => {
    if (options.locked?.()) event.preventDefault()
  })
  backdrop.addEventListener('submit', (event) => {
    if (options.locked?.()) event.preventDefault()
  })
  el.addEventListener('close', () => {
    openDialogs.delete(el)
    el.remove()
    options.onClose?.()
    if (opener?.isConnected) opener.focus()
  })
  document.body.append(el)
  el.showModal()
  openDialogs.set(el, options.locked)
  const initial =
    el.querySelector<HTMLElement>('[autofocus]') ??
    el.querySelector<HTMLElement>(FIRST_FIELD) ??
    el.querySelector<HTMLElement>('[data-cancel]')
  initial?.focus()
  return { el, close: () => el.close() }
}

export function closeDialogs(): void {
  for (const [el, locked] of openDialogs) if (!locked?.()) el.close()
}
