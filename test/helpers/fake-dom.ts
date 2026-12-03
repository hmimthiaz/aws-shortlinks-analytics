import { vi } from 'vitest'

type Listener = (event: FakeEvent) => void

export interface FakeEvent {
  type: string
  target: FakeNode
  key?: string
  defaultPrevented: boolean
  preventDefault: () => void
}

export class FakeNode {
  children: FakeNode[] = []
  attrs: Record<string, string> = {}
  listeners: Record<string, Listener[]> = {}
  style: Record<string, string> = {}
  hidden = false
  disabled = false
  open = false
  value = ''
  isConnected = true
  own = ''
  calls: string[] = []
  readonly classList = {
    toggle: (name: string, force?: boolean) => this.toggleClass(name, force),
    remove: (name: string) => this.toggleClass(name, false),
    add: (name: string) => this.toggleClass(name, true),
    contains: (name: string) => this.classes().includes(name),
  }
  constructor(
    readonly tag: string,
    text = '',
  ) {
    this.own = text
  }
  get id(): string {
    return this.attrs.id ?? ''
  }
  set id(value: string) {
    this.attrs.id = value
  }
  private classes(): string[] {
    return (this.attrs.class ?? '').split(' ').filter(Boolean)
  }
  private toggleClass(name: string, force?: boolean): boolean {
    const list = this.classes()
    const on = force ?? !list.includes(name)
    this.attrs.class = [...list.filter((c) => c !== name), ...(on ? [name] : [])].join(' ')
    return on
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value
  }
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null
  }
  removeAttribute(name: string): void {
    delete this.attrs[name]
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) this.children.push(typeof n === 'string' ? new FakeNode('#text', n) : n)
  }
  appendChild(node: FakeNode): FakeNode {
    this.children.push(node)
    return node
  }
  prepend(...nodes: FakeNode[]): void {
    this.children.unshift(...nodes)
  }
  get childNodes(): FakeNode[] {
    return this.children
  }
  replaceChildren(...nodes: (FakeNode | string)[]): void {
    this.children = []
    this.append(...nodes)
  }
  replaceChild(next: FakeNode, old: FakeNode): FakeNode {
    this.children = this.children.map((c) => (c === old ? next : c))
    return old
  }
  remove(): void {
    this.isConnected = false
  }
  focus(): void {
    this.calls.push('focus')
  }
  blur(): void {
    this.calls.push('blur')
  }
  click(): void {
    this.fire('click')
  }
  scrollIntoView(): void {
    this.calls.push('scrollIntoView')
  }
  showModal(): void {
    this.open = true
  }
  close(): void {
    this.open = false
    this.fire('close')
  }
  querySelector(selector: string): FakeNode | null {
    const attr = /^\[([a-z-]+)\]$/.exec(selector)?.[1]
    if (attr) return this.all().find((n) => n !== this && attr in n.attrs) ?? null
    if (!/^[a-z0-9]+(, *[a-z0-9]+)*$/.test(selector)) return null
    const tags = selector.split(',').map((tag) => tag.trim())
    return this.all().find((n) => n !== this && tags.includes(n.tag)) ?? null
  }
  addEventListener(type: string, listener: Listener): void {
    ;(this.listeners[type] ??= []).push(listener)
  }
  removeEventListener(): void {}
  fire(type: string): FakeEvent {
    const event: FakeEvent = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault() {
        event.defaultPrevented = true
      },
    }
    for (const listener of this.listeners[type] ?? []) listener(event)
    return event
  }
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((c) => c.all())]
  }
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join('')
  }
  set textContent(value: string) {
    this.own = value
    this.children = []
  }
}

export interface FakeDom {
  body: FakeNode
  root: FakeNode
}

export function installFakeDom(hash: string): FakeDom {
  const body = new FakeNode('body')
  const root = new FakeNode('main')
  vi.stubGlobal('document', {
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => new FakeNode('#text', text),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    activeElement: null,
    body,
  })
  vi.stubGlobal('location', { hash })
  vi.stubGlobal('history', { state: null, replaceState: () => undefined })
  vi.stubGlobal('HTMLElement', FakeNode)
  return { body, root }
}

export const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

export const byTag = (root: FakeNode, tag: string): FakeNode[] =>
  root.all().filter((n) => n.tag === tag)

export const button = (root: FakeNode, label: string): FakeNode | undefined =>
  byTag(root, 'button').find((b) => b.textContent === label)

export const asElement = (node: FakeNode): HTMLElement => node as unknown as HTMLElement
