import { h } from '../dom.js'
import { icon, type IconName } from './icons.js'

export type Tone = 'success' | 'error' | 'info'

const TONES: Record<Tone, { cls: string; icon: IconName }> = {
  success: { cls: 'alert alert-success shadow-lg text-sm', icon: 'circle-check' },
  error: { cls: 'alert alert-error shadow-lg text-sm', icon: 'circle-alert' },
  info: { cls: 'alert alert-info shadow-lg text-sm', icon: 'info' },
}

const DURATION_MS = 3000

let container: HTMLElement | undefined

function getContainer(): HTMLElement {
  if (container?.isConnected) return container
  container = h('div', { class: 'toast toast-end z-50', role: 'status', 'aria-live': 'polite' })
  document.body.append(container)
  return container
}

export function toast(message: string, tone: Tone = 'info'): void {
  const { cls, icon: name } = TONES[tone]
  const el = h('div', { class: cls }, icon(name), message)
  getContainer().append(el)
  setTimeout(() => el.remove(), DURATION_MS)
}
