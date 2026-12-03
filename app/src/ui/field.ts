import { h } from '../dom.js'
import { icon } from './icons.js'

export type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement

export interface FieldOptions {
  id: string
  label: string
  help?: string
  optional?: boolean
  counter?: number
  control: Control
  validate?: (value: string) => string
}

export interface Field {
  root: HTMLElement
  control: Control
  check(): boolean
  setError(message: string): void
  clearError(): void
}

export function field(options: FieldOptions): Field {
  const { id, label, help, optional, counter, control, validate } = options

  const legend = h('legend', { class: 'fieldset-legend text-sm font-medium pb-1' }, label)
  if (optional)
    legend.append(h('span', { class: 'font-normal text-base-content/50 ml-1' }, '(optional)'))

  control.setAttribute('id', id)
  control.setAttribute('aria-describedby', `${id}-help ${id}-error`)

  const message = h('span', {})
  const errorEl = h('span', {
    class: 'field-error text-error items-center gap-1',
    id: `${id}-error`,
  })
  errorEl.append(icon('circle-alert'), message)
  const row = h(
    'div',
    { class: 'flex justify-between gap-2 text-xs' },
    h('span', { class: 'field-hint text-base-content/60', id: `${id}-help` }, help ?? ''),
    errorEl,
  )
  const countEl =
    counter === undefined
      ? undefined
      : h('span', { class: 'text-base-content/50 shrink-0', id: `${id}-count` }, `0 / ${counter}`)
  if (countEl) row.append(countEl)

  const root = h('fieldset', { class: 'fieldset', id: `f-${id}` }, legend, control, row)

  let showing = false

  function setError(text: string): void {
    showing = true
    message.textContent = text
    root.setAttribute('class', 'fieldset has-error')
    control.setAttribute('aria-invalid', 'true')
  }

  function clearError(): void {
    showing = false
    message.textContent = ''
    root.setAttribute('class', 'fieldset')
    control.removeAttribute('aria-invalid')
  }

  function check(): boolean {
    const error = validate ? validate(control.value) : ''
    if (error) setError(error)
    else clearError()
    return !error
  }

  control.addEventListener('blur', () => {
    if (control.value !== '') check()
  })
  control.addEventListener('input', () => {
    if (countEl) countEl.textContent = `${Array.from(control.value).length} / ${counter}`
    if (showing) check()
  })

  return { root, control, check, setError, clearError }
}

export function checkAll(fields: Field[]): boolean {
  let first: Field | undefined
  for (const f of fields) if (!f.check() && !first) first = f
  first?.control.focus()
  return !first
}

export function applyServerError(
  body: unknown,
  map: Record<string, { field: Field; text?: string }>,
): boolean {
  if (typeof body !== 'object' || body === null) return false
  const { error, message } = body as { error?: unknown; message?: unknown }
  if (typeof error !== 'string' || !Object.hasOwn(map, error)) return false
  const target = map[error]
  if (!target) return false
  const text = typeof message === 'string' && message ? message : (target.text ?? '')
  target.field.setError(text)
  return true
}

export function formAlert(): { el: HTMLElement; show(message: string): void; clear(): void } {
  const el = h('div', { role: 'alert', class: 'alert alert-error alert-soft text-sm hidden' })
  return {
    el,
    show(message) {
      el.textContent = message
      el.setAttribute('class', 'alert alert-error alert-soft text-sm')
    },
    clear() {
      el.textContent = ''
      el.setAttribute('class', 'alert alert-error alert-soft text-sm hidden')
    },
  }
}
