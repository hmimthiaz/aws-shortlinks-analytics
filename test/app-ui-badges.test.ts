import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  categoryBadge,
  entryStateBadge,
  inviteBadge,
  linkBadge,
  linkState,
  viaBadge,
} from '../app/src/ui/badges.js'

class FakeNode {
  children: FakeNode[] = []
  attrs: Record<string, string> = {}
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
  appendChild(node: FakeNode): void {
    this.children.push(node)
  }
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join('')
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

const node = (el: HTMLElement) => el as unknown as FakeNode

describe('linkState', () => {
  it('follows the precedence', () => {
    const hold = { notice: 'n' }
    expect(linkState({ status: 'active', deletedAt: 'x', safetyDisabled: hold })).toBe('deleted')
    expect(linkState({ status: 'active', safetyDisabled: hold, adminDisabled: true })).toBe('hold')
    expect(linkState({ status: 'removed', adminDisabled: true })).toBe('admin')
    expect(linkState({ status: 'removed', ownerDisabled: true })).toBe('removed')
    expect(linkState({ status: 'disabled' })).toBe('paused')
    expect(linkState({ status: 'active' })).toBe('active')
  })
})

describe('badges', () => {
  it('renders the link badge with its notice as a tooltip', () => {
    const badge = node(linkBadge({ status: 'active', safetyDisabled: { notice: '<b>why</b>' } }))
    expect(badge.attrs.class).toContain('badge-error badge-soft tooltip')
    expect(badge.attrs['data-tip']).toBe('<b>why</b>')
    expect(badge.textContent).toBe('Safety hold')
    expect(node(linkBadge({ status: 'active' })).textContent).toBe('Active')
  })

  it('maps invite, via, entry and category values', () => {
    expect(node(inviteBadge('open')).textContent).toBe('Waiting')
    expect(node(inviteBadge('cancelled')).textContent).toBe('Expired')
    expect(node(viaBadge('migration')).textContent).toBe('Migration')
    expect(node(entryStateBadge('preview')).textContent).toBe('Draft')
    expect(node(categoryBadge('phishing')).textContent).toBe('Phishing')
  })

  it('renders unknown values as a ghost badge with the raw text', () => {
    for (const badge of [
      inviteBadge('x'),
      viaBadge('x'),
      entryStateBadge('x'),
      categoryBadge('x'),
    ]) {
      expect(node(badge).attrs.class).toContain('badge-ghost')
      expect(node(badge).textContent).toBe('x')
    }
  })
})
