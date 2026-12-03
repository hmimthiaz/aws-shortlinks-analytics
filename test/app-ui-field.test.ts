import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyServerError, checkAll, field, formAlert } from '../app/src/ui/field.js'

class FakeNode {
  children: FakeNode[] = []
  attrs: Record<string, string> = {}
  listeners: Record<string, (() => void)[]> = {}
  value = ''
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
  removeAttribute(name: string): void {
    delete this.attrs[name]
  }
  append(...nodes: FakeNode[]): void {
    this.children.push(...nodes)
  }
  appendChild(node: FakeNode): void {
    this.children.push(node)
  }
  focus(): void {
    this.calls.push('focus')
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
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join('')
  }
  set textContent(value: string) {
    this.own = value
    this.children = []
  }
}

const original = (globalThis as { document?: unknown }).document

beforeEach(() => {
  ;(globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => new FakeNode('#text', text),
  }
})

afterEach(() => {
  ;(globalThis as { document?: unknown }).document = original
})

const node = (value: unknown) => value as FakeNode
const noX = (value: string) => (value.includes('x') ? 'No x allowed.' : '')
const required = (value: string) => (value === '' ? 'Required.' : '')

function make(validate: (value: string) => string = noX, counter?: number) {
  const control = new FakeNode('input')
  const f = field({
    id: 'code',
    label: 'Code',
    counter,
    control: control as unknown as HTMLInputElement,
    validate,
  })
  return { control, f, root: node(f.root) }
}

const byId = (root: FakeNode, id: string) => root.all().find((n) => n.attrs.id === id)

describe('field', () => {
  it('wires the control and shows an error on blur with a bad value', () => {
    const { control, root } = make()
    expect(control.attrs.id).toBe('code')
    expect(control.attrs['aria-describedby']).toBe('code-help code-error')
    control.value = 'axb'
    control.fire('blur')
    expect(control.attrs['aria-invalid']).toBe('true')
    expect(root.attrs.class).toContain('has-error')
    expect(byId(root, 'code-error')?.textContent).toBe('No x allowed.')
  })

  it('does not validate an empty value on blur', () => {
    const { control } = make(required)
    control.fire('blur')
    expect(control.attrs['aria-invalid']).toBeUndefined()
  })

  it('re-validates on input once an error shows and clears when valid', () => {
    const { control, root } = make()
    control.value = 'x'
    control.fire('blur')
    control.value = 'xy'
    control.fire('input')
    expect(control.attrs['aria-invalid']).toBe('true')
    control.value = 'y'
    control.fire('input')
    expect(control.attrs['aria-invalid']).toBeUndefined()
    expect(root.attrs.class).not.toContain('has-error')
  })

  it('does not validate on input before any error', () => {
    const { control } = make()
    control.value = 'x'
    control.fire('input')
    expect(control.attrs['aria-invalid']).toBeUndefined()
  })

  it('updates the counter on every input', () => {
    const { control, root } = make(noX, 500)
    expect(byId(root, 'code-count')?.textContent).toBe('0 / 500')
    control.value = 'abc'
    control.fire('input')
    expect(byId(root, 'code-count')?.textContent).toBe('3 / 500')
  })
})

describe('checkAll', () => {
  it('shows an error on an empty required field, focuses the first invalid and returns false', () => {
    const a = make(required)
    const b = make(required)
    a.control.value = 'ok'
    expect(checkAll([a.f, b.f])).toBe(false)
    expect(a.control.calls).toEqual([])
    expect(b.control.calls).toEqual(['focus'])
    expect(b.control.attrs['aria-invalid']).toBe('true')
  })

  it('returns true when all pass', () => {
    const a = make(required)
    a.control.value = 'ok'
    expect(checkAll([a.f])).toBe(true)
  })
})

describe('applyServerError', () => {
  it('sets the mapped field error and returns true', () => {
    const { f, root } = make()
    const body = { error: 'code_taken', message: 'Taken.' }
    expect(applyServerError(body, { code_taken: { field: f } })).toBe(true)
    expect(byId(root, 'code-error')?.textContent).toBe('Taken.')
  })

  it('falls back to the map text and returns false for unknown codes', () => {
    const { f, root } = make()
    expect(
      applyServerError({ error: 'code_taken' }, { code_taken: { field: f, text: 'Fallback.' } }),
    ).toBe(true)
    expect(byId(root, 'code-error')?.textContent).toBe('Fallback.')
    expect(applyServerError({ error: 'nope' }, { code_taken: { field: f } })).toBe(false)
  })
})

describe('formAlert', () => {
  it('starts hidden, shows a message and clears it', () => {
    const alert = formAlert()
    const el = node(alert.el)
    expect(el.attrs.role).toBe('alert')
    expect(el.attrs.class).toContain('hidden')
    alert.show('Something went wrong.')
    expect(el.textContent).toBe('Something went wrong.')
    expect(el.attrs.class).not.toContain('hidden')
    alert.clear()
    expect(el.textContent).toBe('')
    expect(el.attrs.class).toContain('hidden')
  })
})
