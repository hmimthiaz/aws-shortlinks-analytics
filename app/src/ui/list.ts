import { SEARCH_MAX_CHARS, SEARCH_MIN_CHARS } from '../../../src/shared/search.js'
import { api } from '../api.js'
import { h } from '../dom.js'
import { countText } from '../format.js'
import { icon } from './icons.js'
import { apiPath, listHash, parseListHash } from './list-state.js'
import { emptyState } from './rows.js'

export interface ListOptions<T> {
  endpoint: string
  baseParams?: Record<string, string>
  tabs?: { href: string; label: string; countKey?: string; active: boolean }[]
  searchPlaceholder: string
  filter?: { param: string; label: string; options: [string, string][] }
  noun: [string, string]
  note?: Node
  renderRow: (item: T, reload: () => void) => HTMLElement
  empty: () => HTMLElement
  onSignedOut: () => void
  onCounts?: (counts: Record<string, number>) => void
}

interface Page<T> {
  items: T[]
  nextCursor?: string
  counts?: Record<string, number>
}

const DEBOUNCE_MS = 300
const SKELETON_ROWS = 5
// No overflow-hidden: a row's ⋯ menu must be able to open past the card's edge.
const CARD = 'card bg-base-100 border border-base-300'

function skeleton(): HTMLElement {
  const list = h('ul')
  for (let i = 0; i < SKELETON_ROWS; i++)
    list.append(
      h(
        'li',
        { class: 'px-4 py-3 border-b border-base-300 space-y-2' },
        h('div', { class: 'skeleton h-4 w-48' }),
        h('div', { class: 'skeleton h-3 w-72 max-w-full' }),
      ),
    )
  return h('div', { class: CARD, 'aria-busy': 'true' }, list)
}

function errorAlert(onRetry: () => void): HTMLElement {
  const retry = h('button', { type: 'button', class: 'btn btn-sm' }, icon('rotate-cw'), 'Retry')
  retry.addEventListener('click', onRetry)
  return h(
    'div',
    { role: 'alert', class: 'alert alert-error alert-soft mb-4' },
    icon('circle-alert'),
    h(
      'div',
      {},
      h('div', { class: 'font-medium' }, "Couldn't load this page"),
      h('div', { class: 'text-xs' }, 'Temporarily unavailable. Try again in a minute.'),
    ),
    retry,
  )
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  )
}

function asPage<T>(body: unknown): Page<T> {
  const page = (body ?? {}) as Partial<Page<T>>
  return {
    items: Array.isArray(page.items) ? page.items : [],
    nextCursor: typeof page.nextCursor === 'string' ? page.nextCursor : undefined,
    counts: page.counts,
  }
}

export function mountList<T>(root: HTMLElement, options: ListOptions<T>): void {
  const start = parseListHash(location.hash)
  const filterParam = options.filter?.param
  let q = start.params.q ?? ''
  let filterValue = filterParam ? (start.params[filterParam] ?? '') : ''
  let items: T[] = []
  let cursor: string | undefined
  let generation = 0
  let controller: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let sentQuery = ''

  const body = h('div')
  const tabBadges = new Map<string, HTMLElement>()

  const searchInput = h('input', {
    type: 'search',
    class: 'grow',
    placeholder: options.searchPlaceholder,
    'aria-label': options.searchPlaceholder,
    maxlength: String(SEARCH_MAX_CHARS),
  }) as HTMLInputElement
  searchInput.value = q
  const clearButton = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-sm btn-ghost shrink-0',
      'aria-label': 'Clear search and filter',
    },
    icon('x'),
    h('span', { class: 'hidden sm:inline' }, 'Clear'),
  )
  const toolbar = h(
    'div',
    { class: 'flex gap-2 mb-4' },
    h(
      'label',
      { class: 'input input-sm flex-1 min-w-0 sm:flex-none sm:w-80' },
      icon('search', 'opacity-50'),
      searchInput,
      h('kbd', { class: 'kbd kbd-xs opacity-50 hidden sm:inline-flex' }, '/'),
    ),
  )
  let filterSelect: HTMLSelectElement | undefined
  if (options.filter) {
    filterSelect = h('select', {
      class: 'select select-sm w-32 sm:w-44 shrink-0',
      'aria-label': options.filter.label,
    }) as HTMLSelectElement
    filterSelect.append(h('option', { value: '' }, options.filter.label))
    for (const [value, label] of options.filter.options)
      filterSelect.append(h('option', { value }, label))
    filterSelect.value = filterValue
    toolbar.append(filterSelect)
  }
  toolbar.append(clearButton)

  function hasQuery(): boolean {
    return effectiveQuery() !== '' || filterValue !== ''
  }

  function syncClear(): void {
    clearButton.hidden = !hasQuery()
  }

  function detached(): boolean {
    return !root.isConnected || parseListHash(location.hash).path !== start.path
  }

  function saveHash(): void {
    if (detached()) return
    const params: Record<string, string> = { ...start.params, q }
    if (filterParam) params[filterParam] = filterValue
    history.replaceState(history.state, '', listHash({ path: start.path, params }))
  }

  function effectiveQuery(): string {
    return q.length >= SEARCH_MIN_CHARS ? q : ''
  }

  function requestParams(): Record<string, string> {
    const params: Record<string, string> = { ...options.baseParams, q: effectiveQuery() }
    if (filterParam) params[filterParam] = filterValue
    return params
  }

  function render(state: 'loading' | 'more' | 'idle' | 'error'): void {
    if (state === 'loading') {
      body.replaceChildren(skeleton())
      return
    }
    if (state === 'error' && items.length === 0) {
      body.replaceChildren(errorAlert(() => void load(cursor)))
      return
    }
    if (items.length === 0 && !cursor) {
      body.replaceChildren(
        h(
          'div',
          { class: CARD },
          hasQuery()
            ? emptyState(
                'search-x',
                'No matches',
                'Try a different search or clear the filter.',
                clearAction(),
              )
            : options.empty(),
        ),
      )
      return
    }
    const card = h('div', { class: CARD })
    if (items.length > 0)
      card.append(h('ul', {}, ...items.map((item) => options.renderRow(item, reload))))
    if (state === 'error') {
      body.replaceChildren(
        card,
        errorAlert(() => void load(cursor)),
      )
      return
    }
    card.append(footer(state === 'more'))
    body.replaceChildren(card)
  }

  function moreButton(label: string, loading: boolean): HTMLElement {
    const button = h(
      'button',
      { type: 'button', class: 'btn btn-sm btn-ghost' },
      loading ? icon('loader-circle', 'animate-spin') : icon('chevrons-down'),
      label,
    ) as HTMLButtonElement
    button.disabled = loading
    button.addEventListener('click', () => void load(cursor))
    return button
  }

  function footer(loading: boolean): HTMLElement {
    const bar = h('div', {
      class:
        'border-t border-base-300 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-base-content/60',
    })
    if (items.length === 0) {
      bar.append(
        h('span', {}, 'No matches in the items checked so far'),
        moreButton('Keep searching', loading),
      )
      return bar
    }
    bar.append(h('span', {}, countText(items.length, options.noun[0], options.noun[1])))
    bar.append(cursor ? moreButton('Load more', loading) : h('span', {}, 'That’s everything'))
    return bar
  }

  function clearAction(): HTMLElement {
    const button = h('button', { type: 'button', class: 'btn btn-sm' }, icon('x'), 'Clear')
    button.addEventListener('click', clearAll)
    return button
  }

  function updateCounts(counts: Record<string, number> | undefined): void {
    if (!counts) return
    options.onCounts?.(counts)
    for (const [key, badge] of tabBadges) {
      const value = counts[key]
      badge.textContent = value === undefined ? '' : String(value)
      badge.hidden = value === undefined
    }
  }

  async function load(from: string | undefined): Promise<void> {
    controller?.abort()
    controller = new AbortController()
    const mine = ++generation
    if (from === undefined) {
      items = []
      cursor = undefined
    }
    sentQuery = effectiveQuery()
    render(from === undefined ? 'loading' : 'more')
    const res = await api(apiPath(options.endpoint, requestParams(), from), {
      signal: controller.signal,
    })
    if (mine !== generation) return
    if (!root.isConnected) {
      teardown()
      return
    }
    if (res.status === 401) {
      options.onSignedOut()
      return
    }
    if (res.status !== 200) {
      render('error')
      return
    }
    const page = asPage<T>(res.body)
    items = from === undefined ? page.items : [...items, ...page.items]
    cursor = page.nextCursor
    if (from === undefined) updateCounts(page.counts)
    render('idle')
  }

  function reload(): void {
    void load(undefined)
  }

  function clearAll(): void {
    clearTimeout(timer)
    q = ''
    filterValue = ''
    searchInput.value = ''
    if (filterSelect) filterSelect.value = ''
    syncClear()
    saveHash()
    reload()
  }

  searchInput.addEventListener('input', () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (detached()) {
        teardown()
        return
      }
      q = searchInput.value.trim()
      syncClear()
      saveHash()
      if (effectiveQuery() !== sentQuery) reload()
    }, DEBOUNCE_MS)
  })
  filterSelect?.addEventListener('change', () => {
    filterValue = filterSelect.value
    syncClear()
    saveHash()
    reload()
  })
  clearButton.addEventListener('click', clearAll)

  function teardown(): void {
    clearTimeout(timer)
    controller?.abort()
    document.removeEventListener('keydown', onKey)
  }

  function onKey(event: KeyboardEvent): void {
    if (!root.isConnected) {
      teardown()
      return
    }
    if (event.key !== '/' || isEditable(event.target)) return
    event.preventDefault()
    searchInput.focus()
  }
  document.addEventListener('keydown', onKey)

  const children: Node[] = []
  if (options.tabs) children.push(tabBar(options.tabs, tabBadges))
  if (options.note) children.push(options.note)
  children.push(toolbar)
  children.push(body)
  root.replaceChildren(...children)
  syncClear()
  reload()
}

function tabBar(
  tabs: NonNullable<ListOptions<unknown>['tabs']>,
  badges: Map<string, HTMLElement>,
): HTMLElement {
  const bar = h('nav', { class: 'tabs tabs-border mb-4', 'aria-label': 'Sections' })
  for (const tab of tabs) {
    const link = h(
      'a',
      { href: tab.href, class: tab.active ? 'tab tab-active gap-2' : 'tab gap-2' },
      tab.label,
    )
    if (tab.active) link.setAttribute('aria-current', 'page')
    if (tab.countKey) {
      const badge = h('span', {
        class: tab.active ? 'badge badge-xs badge-primary' : 'badge badge-xs badge-ghost',
      })
      badge.hidden = true
      badges.set(tab.countKey, badge)
      link.append(badge)
    }
    bar.append(link)
  }
  return bar
}
