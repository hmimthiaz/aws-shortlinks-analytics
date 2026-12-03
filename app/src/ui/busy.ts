import { icon } from './icons.js'

export function busy(button: HTMLButtonElement, label: string): () => void {
  const children = Array.from(button.childNodes)
  const wasDisabled = button.disabled
  button.disabled = true
  button.replaceChildren(icon('loader-circle', 'size-4 animate-spin'), label)
  return () => {
    button.replaceChildren(...children)
    button.disabled = wasDisabled
  }
}
