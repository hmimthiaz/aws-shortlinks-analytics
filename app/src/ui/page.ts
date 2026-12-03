import { h } from '../dom.js'
import { icon, type IconName } from './icons.js'

const VALUE_CLASS: Record<'plain' | 'warning' | 'error', string> = {
  plain: 'text-2xl font-bold tabular-nums mt-1',
  warning: 'text-2xl font-bold tabular-nums mt-1 text-warning',
  error: 'text-2xl font-bold tabular-nums mt-1 text-error',
}

export function pageHeader(o: {
  title: string | Node
  description?: string
  back?: { href: string; label: string }
  actions?: Node[]
}): HTMLElement {
  const text = h('div', { class: 'min-w-0' })
  if (o.back)
    text.append(
      h(
        'a',
        { class: 'link link-hover text-sm inline-flex items-center gap-1 mb-1', href: o.back.href },
        icon('arrow-left'),
        o.back.label,
      ),
    )
  text.append(h('h1', { class: 'text-2xl font-bold' }, o.title))
  if (o.description)
    text.append(h('p', { class: 'text-sm text-base-content/70 mt-1' }, o.description))
  const header = h('div', { class: 'flex flex-wrap items-start justify-between gap-3 mb-6' }, text)
  if (o.actions && o.actions.length > 0)
    header.append(h('div', { class: 'flex flex-wrap items-center gap-2' }, ...o.actions))
  return header
}

export function statTiles(
  tiles: {
    label: string
    value: string
    desc?: Node | string
    tone?: 'warning' | 'error'
    icon?: IconName
  }[],
  gridClass: string,
): HTMLElement {
  return h(
    'div',
    { class: gridClass },
    ...tiles.map((tile) => {
      const label = h(
        'div',
        { class: 'flex items-center gap-2 text-sm text-base-content/70' },
        tile.label,
      )
      if (tile.icon) label.prepend(icon(tile.icon))
      const card = h(
        'div',
        { class: 'rounded-box border border-base-300 bg-base-100 p-4' },
        label,
        h('div', { class: VALUE_CLASS[tile.tone ?? 'plain'] }, tile.value),
      )
      if (tile.desc !== undefined)
        card.append(h('div', { class: 'text-xs text-base-content/60 mt-1' }, tile.desc))
      return card
    }),
  )
}

export function noteLine(text: string): HTMLElement {
  return h(
    'p',
    { class: 'flex items-center gap-2 text-xs text-base-content/60 mb-4' },
    icon('info'),
    text,
  )
}
