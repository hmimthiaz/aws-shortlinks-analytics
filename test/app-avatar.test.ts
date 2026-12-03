import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { avatar, initials, personLabel } from '../app/src/avatar.js'

class FakeNode {
  children: FakeNode[] = []
  attrs: Record<string, string> = {}
  listeners: Record<string, (() => void)[]> = {}
  constructor(
    readonly tag: string,
    public own = '',
  ) {}
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value
  }
  append(...nodes: FakeNode[]): void {
    this.children.push(...nodes)
  }
  addEventListener(type: string, listener: () => void): void {
    ;(this.listeners[type] ??= []).push(listener)
  }
  fire(type: string): void {
    for (const listener of this.listeners[type] ?? []) listener()
  }
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join('')
  }
  replaceChildren(...nodes: FakeNode[]): void {
    this.own = ''
    this.children = [...nodes]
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
    createTextNode: (text: string) => new FakeNode('#text', text),
  }
})

afterEach(() => {
  ;(globalThis as { document?: unknown }).document = original
})

const PICTURE = 'https://lh3.googleusercontent.com/a/x'
const render = (person: Parameters<typeof avatar>[0]) => avatar(person, 'sm') as unknown as FakeNode

describe('avatar', () => {
  it('loads the picture from Google without sending a referrer', () => {
    const box = render({ email: 'a@x.test', name: 'Ann Lee', picture: PICTURE })
    const inner = box.children[0]
    const img = inner?.children[0]
    expect(img?.tag).toBe('img')
    expect(img?.attrs).toMatchObject({ src: PICTURE, alt: '', referrerpolicy: 'no-referrer' })
    expect(box.attrs).toMatchObject({ class: 'avatar', 'aria-hidden': 'true' })
    expect(inner?.attrs.class).toBe('w-8 rounded-full')
  })

  it('falls back to initials when the picture fails to load', () => {
    const box = render({ email: 'a@x.test', name: 'Ann Lee', picture: PICTURE })
    box.children[0]?.children[0]?.fire('error')
    expect(box.attrs.class).toBe('avatar avatar-placeholder')
    expect(box.children[0]?.attrs.class).toBe('w-8 rounded-full bg-neutral text-neutral-content')
    expect(box.textContent).toBe('AL')
  })

  it('shows initials when there is no picture', () => {
    const box = render({ email: 'a@x.test', name: 'Ann Lee' })
    expect(box.attrs.class).toBe('avatar avatar-placeholder')
    expect(box.children[0]?.children[0]?.attrs.class).toBe('text-xs')
    expect(box.textContent).toBe('AL')
  })

  it('uses the larger box and text for md', () => {
    const box = avatar({ email: 'a@x.test', name: 'Ann Lee' }, 'md') as unknown as FakeNode
    expect(box.children[0]?.attrs.class).toContain('w-12')
    expect(box.children[0]?.children[0]?.attrs.class).toBe('text-base')
  })

  it('renders a name with markup as text', () => {
    const box = render({ email: 'a@x.test', name: '<b>x</b>' })
    expect(box.children[0]?.children[0]?.tag).toBe('span')
    expect(box.textContent).toBe('<')
  })
})

describe('initials', () => {
  it('takes the first letters of the first two words of the name', () => {
    expect(initials({ email: 'a@x.test', name: 'ann marie lee' })).toBe('AM')
    expect(initials({ email: 'a@x.test', name: 'Ann' })).toBe('A')
  })

  it('falls back to the first letter of the email', () => {
    expect(initials({ email: 'zoe@x.test' })).toBe('Z')
  })

  it('keeps a letter outside the basic plane whole', () => {
    expect(initials({ email: 'a@x.test', name: '𝒜nn' })).toBe('𝒜')
  })
})

describe('personLabel', () => {
  it('prefers the name and falls back to the email', () => {
    expect(personLabel({ email: 'a@x.test', name: 'Ann Lee' })).toBe('Ann Lee')
    expect(personLabel({ email: 'a@x.test' })).toBe('a@x.test')
  })
})
