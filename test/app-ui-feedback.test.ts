import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { busy } from '../app/src/ui/busy.js'
import { confirmDialog } from '../app/src/ui/confirm.js'
import { closeDialogs, openDialog } from '../app/src/ui/dialog.js'

class FakeNode {
  children: FakeNode[] = []
  attrs: Record<string, string> = {}
  listeners: Record<string, (() => void)[]> = {}
  parent: FakeNode | undefined
  disabled = false
  value = ''
  isConnected = true
  own = ''
  calls: string[] = []
  constructor(
    readonly tag: string,
    text = '',
  ) {
    this.own = text
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value
  }
  append(...nodes: FakeNode[]): void {
    for (const node of nodes) node.parent = this
    this.children.push(...nodes)
  }
  appendChild(node: FakeNode): void {
    this.append(node)
  }
  replaceChildren(...nodes: (FakeNode | string)[]): void {
    this.children = []
    this.append(...nodes.map((n) => (typeof n === 'string' ? new FakeNode('#text', n) : n)))
  }
  get childNodes(): FakeNode[] {
    return this.children
  }
  remove(): void {
    this.isConnected = false
    this.calls.push('remove')
  }
  focus(): void {
    this.calls.push('focus')
  }
  showModal(): void {
    this.calls.push('showModal')
  }
  close(): void {
    this.calls.push('close')
  }
  addEventListener(type: string, listener: () => void): void {
    ;(this.listeners[type] ??= []).push(listener)
  }
  fire(type: string): void {
    for (const listener of this.listeners[type] ?? []) listener()
  }
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((c) => c.all())]
  }
  querySelector(selector: string): FakeNode | null {
    const match = (n: FakeNode): boolean =>
      selector.split(',').some((part) => {
        const s = part.trim()
        if (s === '[autofocus]') return 'autofocus' in n.attrs
        if (s === '[data-cancel]') return 'data-cancel' in n.attrs
        const tag = s.replace(':not([disabled])', '')
        return n.tag === tag && !n.disabled
      })
    return this.all().find((n) => n !== this && match(n)) ?? null
  }
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join('')
  }
  set textContent(value: string) {
    this.own = value
    this.children = []
  }
}

const original = (globalThis as { document?: unknown }).document
let body: FakeNode
let opener: FakeNode

beforeEach(() => {
  body = new FakeNode('body')
  opener = new FakeNode('a')
  ;(globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => new FakeNode('#text', text),
    body,
    activeElement: opener,
  }
})

afterEach(() => {
  ;(globalThis as { document?: unknown }).document = original
})

const node = (value: unknown) => value as FakeNode
const byClass = (root: FakeNode, cls: string) =>
  root.all().find((n) => (n.attrs.class ?? '').split(' ').includes(cls))
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('busy', () => {
  it('disables, shows the label, and restore puts back the children and enabled state', () => {
    const button = new FakeNode('button')
    const label = new FakeNode('#text', 'Save')
    button.append(label)
    const restore = busy(button as unknown as HTMLButtonElement, 'Saving…')
    expect(button.disabled).toBe(true)
    expect(button.textContent).toBe('Saving…')
    restore()
    expect(button.disabled).toBe(false)
    expect(button.children).toEqual([label])
  })

  it('draws an animate-spin svg and never uses the loading class', () => {
    const button = new FakeNode('button')
    busy(button as unknown as HTMLButtonElement, 'Saving…')
    const all = button.all()
    expect(all.some((n) => n.tag === 'svg' && n.attrs.class?.includes('animate-spin'))).toBe(true)
    expect(all.some((n) => (n.attrs.class ?? '').split(' ').includes('loading'))).toBe(false)
  })
})

describe('openDialog', () => {
  it('removes the element and focuses the opener on close', () => {
    let closed = 0
    const handle = openDialog([], { onClose: () => closed++ })
    const dialog = node(handle.el)
    expect(dialog.calls).toContain('showModal')
    dialog.fire('close')
    expect(dialog.calls).toContain('remove')
    expect(closed).toBe(1)
    expect(opener.calls).toContain('focus')
  })
})

describe('closeDialogs', () => {
  const tracked = (options: Parameters<typeof openDialog>[1] = {}) => {
    const dialog = node(openDialog([], options).el)
    let closes = 0
    dialog.close = () => {
      closes++
      dialog.fire('close')
    }
    return { dialog, closes: () => closes }
  }

  it('closes every open dialog through its normal close path, once', () => {
    let closed = 0
    const first = tracked({ onClose: () => closed++ })
    const second = tracked({ onClose: () => closed++ })
    closeDialogs()
    expect(closed).toBe(2)
    expect(first.dialog.calls).toContain('remove')
    expect(second.dialog.calls).toContain('remove')
    closeDialogs()
    expect(first.closes()).toBe(1)
    expect(second.closes()).toBe(1)
  })

  it('leaves a locked dialog open', () => {
    let locked = true
    const busy = tracked({ locked: () => locked })
    closeDialogs()
    expect(busy.closes()).toBe(0)
    locked = false
    closeDialogs()
    expect(busy.closes()).toBe(1)
  })
})

describe('confirmDialog', () => {
  const open = (onConfirm: () => Promise<string | undefined>, typeToConfirm?: string) => {
    const handle = confirmDialog({
      title: 'Delete',
      body: 'Gone for good.',
      confirmLabel: 'Delete',
      typeToConfirm,
      onConfirm,
    })
    const root = node(handle.el)
    const action = root.all().find((n) => n.tag === 'button' && n.textContent === 'Delete')
    if (!action) throw new Error('no action button')
    return { root, action, handle }
  }

  it('keeps the action disabled until the typed text matches exactly', () => {
    const { root, action } = open(() => Promise.resolve(undefined), 'a@b.c')
    const input = root.all().find((n) => n.tag === 'input')
    if (!input) throw new Error('no input')
    expect(action.disabled).toBe(true)
    input.value = 'a@b'
    input.fire('input')
    expect(action.disabled).toBe(true)
    input.value = 'a@b.c'
    input.fire('input')
    expect(action.disabled).toBe(false)
  })

  it('stays open and shows the returned message', async () => {
    const { root, action, handle } = open(() => Promise.resolve('Nope'))
    let closes = 0
    node(handle.el).close = () => closes++
    action.fire('click')
    await flush()
    expect(closes).toBe(0)
    expect(byClass(root, 'alert-error')?.textContent).toBe('Nope')
    expect(byClass(root, 'alert-error')?.attrs.class).not.toContain('hidden')
    expect(action.disabled).toBe(false)
    expect(action.textContent).toBe('Delete')
  })

  it('shows a generic message when onConfirm throws', async () => {
    const { root, action } = open(() => Promise.reject(new Error('boom')))
    action.fire('click')
    await flush()
    expect(byClass(root, 'alert-error')?.textContent).toBe('Something went wrong. Try again.')
  })

  it('closes once when onConfirm resolves undefined', async () => {
    const { action, handle } = open(() => Promise.resolve(undefined))
    let closes = 0
    node(handle.el).close = () => closes++
    action.fire('click')
    await flush()
    expect(closes).toBe(1)
  })
})
