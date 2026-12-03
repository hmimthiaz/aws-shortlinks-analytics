import { h } from '../dom.js'
import { busy } from './busy.js'
import { openDialog, type DialogHandle } from './dialog.js'
import { icon } from './icons.js'

export interface ConfirmOptions {
  title: string
  body: string | Node
  confirmLabel: string
  danger?: boolean
  typeToConfirm?: string
  onConfirm: () => Promise<string | undefined>
}

const ERROR_HIDDEN = 'alert alert-error alert-soft mt-3 hidden'
const ERROR_SHOWN = 'alert alert-error alert-soft mt-3'
const FAILED = 'Something went wrong. Try again.'

export function confirmDialog(options: ConfirmOptions): DialogHandle {
  const danger = options.danger ?? true
  const badge = h(
    'div',
    {
      class: `flex size-9 shrink-0 items-center justify-center rounded-full ${danger ? 'bg-error/10 text-error' : 'bg-base-200'}`,
    },
    icon(danger ? 'triangle-alert' : 'info'),
  )
  const text = h(
    'div',
    { class: 'min-w-0 flex-1' },
    h('h3', { class: 'font-semibold text-base' }, options.title),
    h('p', { class: 'text-base-content/70 mt-1' }, options.body),
  )
  const cancel = h(
    'button',
    { type: 'button', class: 'btn btn-sm btn-ghost', 'data-cancel': '' },
    'Cancel',
  ) as HTMLButtonElement
  const action = h(
    'button',
    { type: 'button', class: danger ? 'btn btn-sm btn-error' : 'btn btn-sm btn-primary' },
    options.confirmLabel,
  ) as HTMLButtonElement
  const error = h('div', { role: 'alert', class: ERROR_HIDDEN })
  const content: Node[] = [h('div', { class: 'flex gap-3' }, badge, text)]

  if (options.typeToConfirm !== undefined) {
    const expected = options.typeToConfirm
    const input = h('input', {
      class: 'input input-sm w-full mt-1 mono',
      autocomplete: 'off',
      type: 'text',
    }) as HTMLInputElement
    action.disabled = true
    input.addEventListener('input', () => {
      action.disabled = input.value !== expected
    })
    content.push(h('label', { class: 'mt-3 block text-sm' }, `Type ${expected} to confirm`, input))
  }
  content.push(error, h('div', { class: 'modal-action' }, cancel, action))

  let running = false
  const handle = openDialog(content, { locked: () => running })
  cancel.addEventListener('click', () => {
    if (!running) handle.close()
  })
  const run = async (): Promise<void> => {
    running = true
    cancel.disabled = true
    const restore = busy(action, `${options.confirmLabel}…`)
    let failure: string | undefined
    try {
      failure = await options.onConfirm()
    } catch {
      failure = FAILED
    }
    running = false
    cancel.disabled = false
    if (failure === undefined) {
      handle.close()
      return
    }
    restore()
    error.textContent = failure
    error.setAttribute('class', ERROR_SHOWN)
  }
  action.addEventListener('click', () => void run())
  return handle
}
