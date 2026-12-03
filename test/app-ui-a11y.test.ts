import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  asElement,
  button,
  byTag,
  flush,
  installFakeDom,
  type FakeDom,
  type FakeEvent,
  type FakeNode,
} from './helpers/fake-dom.js'

const apiMock = vi.hoisted(() => vi.fn())
vi.mock('../app/src/api.js', () => ({ api: apiMock }))

const { mountList } = await import('../app/src/ui/list.js')
const { openDialog } = await import('../app/src/ui/dialog.js')
const { confirmDialog } = await import('../app/src/ui/confirm.js')
const { rowMenu } = await import('../app/src/ui/rows.js')

let dom: FakeDom
let replaceState: ReturnType<typeof vi.fn>

beforeEach(() => {
  dom = installFakeDom('#/links')
  replaceState = vi.fn()
  vi.stubGlobal('history', { state: null, replaceState })
  apiMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const node = (value: unknown) => value as FakeNode
const keyEvent = (target: FakeNode, key: string): FakeEvent => ({
  type: 'keydown',
  target,
  key,
  defaultPrevented: false,
  preventDefault: () => undefined,
})

describe('mountList search', () => {
  function mount(tabs?: { href: string; label: string; active: boolean }[]) {
    mountList<{ id: string }>(asElement(dom.root), {
      endpoint: '/api/links',
      tabs,
      searchPlaceholder: 'Search links',
      noun: ['link', 'links'],
      renderRow: (item) => document.createElement(item.id),
      empty: () => document.createElement('div'),
      onSignedOut: () => undefined,
    })
    const input = byTag(dom.root, 'input')[0]
    if (!input) throw new Error('no search input')
    return input
  }
  const clear = () =>
    dom.root.all().find((n) => n.attrs['aria-label'] === 'Clear search and filter')

  it('caps the search at 100 characters', () => {
    apiMock.mockResolvedValue({ status: 200, body: { items: [] } })
    expect(mount().attrs.maxlength).toBe('100')
  })

  it('drops a pending search and aborts the request once the route changes', () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    apiMock.mockImplementation((_path: string, init: { signal: AbortSignal }) => {
      signal = init.signal
      return new Promise(() => undefined)
    })
    const input = mount()
    input.value = 'abc'
    input.fire('input')
    location.hash = '#/settings'
    vi.advanceTimersByTime(300)
    expect(replaceState).not.toHaveBeenCalled()
    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(signal?.aborted).toBe(true)
  })

  it('drops a pending search once the list is detached', () => {
    vi.useFakeTimers()
    apiMock.mockResolvedValue({ status: 200, body: { items: [] } })
    const input = mount()
    input.value = 'abc'
    input.fire('input')
    dom.root.remove()
    vi.advanceTimersByTime(300)
    expect(replaceState).not.toHaveBeenCalled()
    expect(apiMock).toHaveBeenCalledTimes(1)
  })

  it('saves the query in its own route and sends it', () => {
    vi.useFakeTimers()
    apiMock.mockResolvedValue({ status: 200, body: { items: [] } })
    const input = mount()
    input.value = ' ab '
    input.fire('input')
    vi.advanceTimersByTime(300)
    expect(replaceState).toHaveBeenCalledWith(null, '', '#/links?q=ab')
    expect(apiMock).toHaveBeenLastCalledWith('/api/links?q=ab', expect.anything())
    expect(clear()?.hidden).toBe(false)
  })

  it('treats a one-character query as no search', () => {
    vi.useFakeTimers()
    apiMock.mockResolvedValue({ status: 200, body: { items: [] } })
    const input = mount()
    input.value = 'a'
    input.fire('input')
    vi.advanceTimersByTime(300)
    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(apiMock).toHaveBeenCalledWith('/api/links', expect.anything())
    expect(clear()?.hidden).toBe(true)
  })

  it('renders tabs as navigation links marking the current page', () => {
    apiMock.mockResolvedValue({ status: 200, body: { items: [] } })
    mount([
      { href: '#/a', label: 'A', active: true },
      { href: '#/b', label: 'B', active: false },
    ])
    const nav = byTag(dom.root, 'nav')[0]
    expect(nav?.attrs['aria-label']).toBeTruthy()
    const links = byTag(nav as FakeNode, 'a')
    expect(links.map((a) => a.attrs['aria-current'])).toEqual(['page', undefined])
    expect(dom.root.all().some((n) => n.attrs.role === 'tablist' || n.attrs.role === 'tab')).toBe(
      false,
    )
  })
})

describe('openDialog labelling', () => {
  it('points aria-labelledby at its first heading', () => {
    const heading = document.createElement('h3')
    const handle = openDialog([document.createElement('p'), heading])
    const id = node(handle.el).attrs['aria-labelledby']
    expect(id).toBeTruthy()
    expect(node(heading).id).toBe(id)
  })

  it('refuses Esc and the backdrop while locked', () => {
    let locked = true
    const handle = openDialog([], { locked: () => locked })
    const el = node(handle.el)
    const backdrop = byTag(el, 'form')[0]
    expect(el.fire('cancel').defaultPrevented).toBe(true)
    expect(backdrop?.fire('submit').defaultPrevented).toBe(true)
    locked = false
    expect(el.fire('cancel').defaultPrevented).toBe(false)
    expect(backdrop?.fire('submit').defaultPrevented).toBe(false)
  })
})

describe('confirmDialog while running', () => {
  it('cannot be cancelled until onConfirm settles', async () => {
    let settle: (value: string | undefined) => void = () => undefined
    const handle = confirmDialog({
      title: 'Delete',
      body: 'Gone.',
      confirmLabel: 'Delete',
      onConfirm: () => new Promise((resolve) => (settle = resolve)),
    })
    const el = node(handle.el)
    expect(el.attrs['aria-labelledby']).toBeTruthy()
    button(el, 'Delete')?.fire('click')
    const cancel = button(el, 'Cancel')
    expect(cancel?.disabled).toBe(true)
    cancel?.fire('click')
    expect(el.open).toBe(true)
    expect(el.fire('cancel').defaultPrevented).toBe(true)
    settle('Nope')
    await flush()
    expect(cancel?.disabled).toBe(false)
    expect(el.fire('cancel').defaultPrevented).toBe(false)
    cancel?.fire('click')
    expect(el.open).toBe(false)
  })
})

describe('rowMenu', () => {
  function menu(onSelect = vi.fn()) {
    const wrapper = node(
      rowMenu([
        { label: 'Open', icon: 'arrow-right', href: '#/links/abc' },
        { label: 'Pause', icon: 'ban', onSelect },
      ]),
    )
    const trigger = wrapper.all().find((n) => n.attrs['aria-label'] === 'More actions')
    if (!trigger) throw new Error('no trigger')
    return { wrapper, trigger, onSelect }
  }
  const isOpen = (wrapper: FakeNode) => !wrapper.classList.contains('dropdown-close')

  it('is a closed menu button to start with', () => {
    const { wrapper, trigger } = menu()
    expect(trigger.attrs['aria-haspopup']).toBe('menu')
    expect(trigger.attrs['aria-expanded']).toBe('false')
    expect(isOpen(wrapper)).toBe(false)
    expect(byTag(wrapper, 'a')[0]?.attrs.href).toBe('#/links/abc')
  })

  it('opens on click and returns focus to the trigger after a choice', () => {
    const { wrapper, trigger, onSelect } = menu()
    trigger.fire('click')
    expect(trigger.attrs['aria-expanded']).toBe('true')
    expect(isOpen(wrapper)).toBe(true)
    button(wrapper, 'Pause')?.fire('click')
    expect(onSelect).toHaveBeenCalledOnce()
    expect(trigger.attrs['aria-expanded']).toBe('false')
    expect(isOpen(wrapper)).toBe(false)
    expect(trigger.calls).toContain('focus')
    expect(trigger.calls).not.toContain('blur')
  })

  it('opens with Enter and closes with Escape back on the trigger', () => {
    const { wrapper, trigger } = menu()
    for (const listener of trigger.listeners.keydown ?? []) listener(keyEvent(trigger, 'Enter'))
    expect(trigger.attrs['aria-expanded']).toBe('true')
    for (const listener of wrapper.listeners.keydown ?? []) listener(keyEvent(wrapper, 'Escape'))
    expect(trigger.attrs['aria-expanded']).toBe('false')
    expect(trigger.calls).toContain('focus')
  })

  it('closes when focus leaves it', () => {
    const { wrapper, trigger } = menu()
    trigger.fire('click')
    wrapper.fire('focusout')
    expect(trigger.attrs['aria-expanded']).toBe('false')
  })
})
