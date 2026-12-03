import { h } from '../dom.js'
import { icon, type IconName } from './icons.js'

const VALUE_CLASS: Record<'plain' | 'warning' | 'error', string> = {
  plain: 'text-xl sm:text-2xl font-semibold tabular-nums',
  warning: 'text-xl sm:text-2xl font-semibold tabular-nums text-warning',
  error: 'text-xl sm:text-2xl font-semibold tabular-nums text-error',
}

export function pageHeader(o: {
  title: string | Node
  description?: string
  back?: { href: string; label: string }
  actions?: Node[]
}): HTMLElement {
  const text = h(
    'div',
    { class: 'min-w-0' },
    h('h1', { class: 'text-xl sm:text-2xl font-semibold tracking-tight' }, o.title),
  )
  if (o.description)
    text.append(h('p', { class: 'text-base-content/60 mt-1 hidden sm:block' }, o.description))
  const row = h('div', { class: 'flex items-start justify-between gap-3 mb-4 sm:mb-6' }, text)
  if (o.actions && o.actions.length > 0)
    row.append(h('div', { class: 'flex flex-wrap justify-end gap-2 shrink-0' }, ...o.actions))
  const header = h('header', {})
  if (o.back)
    header.append(
      h(
        'a',
        {
          class: 'link link-hover text-base-content/60 inline-flex items-center gap-1 mb-2',
          href: o.back.href,
        },
        icon('arrow-left'),
        o.back.label,
      ),
    )
  header.append(row)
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
        { class: 'flex items-center justify-between text-xs text-base-content/60' },
        tile.label,
      )
      if (tile.icon)
        label.append(h('span', { class: 'opacity-60 hidden sm:inline' }, icon(tile.icon)))
      const body = h(
        'div',
        { class: 'card-body p-3 sm:p-4 gap-1' },
        label,
        h('div', { class: VALUE_CLASS[tile.tone ?? 'plain'] }, tile.value),
      )
      if (tile.desc !== undefined)
        body.append(
          h(
            'div',
            { class: 'text-[11px] sm:text-xs text-base-content/60 leading-snug' },
            tile.desc,
          ),
        )
      return h('div', { class: 'card bg-base-100 border border-base-300' }, body)
    }),
  )
}

export function noteLine(text: string): HTMLElement {
  return h(
    'p',
    { class: 'text-base-content/60 text-xs mb-4 flex items-start gap-1' },
    icon('info', 'mt-0.5'),
    h('span', {}, text),
  )
}
