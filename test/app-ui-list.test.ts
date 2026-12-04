import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => vi.fn())
vi.mock('../app/src/api.js', () => ({ api: apiMock }))

const { mountList } = await import('../app/src/ui/list.js')
const { noteLine, pageHeader, statTiles } = await import('../app/src/ui/page.js')
const { copyButton, emptyState, linkRow, opensUp, row } = await import('../app/src/ui/rows.js')

class FakeNode {
  children: FakeNode[] = []
  attrs: Record<string, string> = {}
  listeners: Record<string, (() => void)[]> = {}
  hidden = false
  disabled = false
  value = ''
  isConnected = true
  own = ''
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
  prepend(...nodes: FakeNode[]): void {
    this.children.unshift(...nodes)
  }
  replaceChildren(...nodes: FakeNode[]): void {
    this.children = [...nodes]
  }
  remove(): void {
    this.isConnected = false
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
let body: FakeNode

beforeEach(() => {
  body = new FakeNode('body')
  ;(globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => new FakeNode('#text', text),
    addEventListener: () => undefined,
    body,
  }
  vi.stubGlobal('location', { hash: '#/links' })
  vi.stubGlobal('history', { state: null, replaceState: () => undefined })
  apiMock.mockReset()
})

afterEach(() => {
  ;(globalThis as { document?: unknown }).document = original
  vi.unstubAllGlobals()
})

const node = (value: unknown) => value as FakeNode
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const byTag = (root: FakeNode, tag: string) => root.all().filter((n) => n.tag === tag)
const button = (root: FakeNode, label: string) =>
  byTag(root, 'button').find((b) => b.textContent === label)

describe('row', () => {
  it('joins meta pieces with dots and drops empty ones', () => {
    const li = node(row({ title: ['Title'], meta: ['one', undefined, false, '', 'two'] }))
    expect(li.tag).toBe('li')
    expect(li.textContent).toBe('Titleone·two')
  })

  it('leaves out the meta line when every piece is empty', () => {
    const li = node(row({ title: ['Title'], meta: [undefined, false] }))
    expect(li.textContent).toBe('Title')
  })
})

describe('linkRow', () => {
  const link = { code: 'abc', status: 'active', createdAt: '2026-12-01T10:00:00Z', clicks: 1 }

  it('shows the short link, opens its page and copies the full URL', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const li = node(
      linkRow(
        { ...link, destination: 'https://example.com/path?x=1' },
        {
          domain: 'example.com',
          timeZone: 'UTC',
          menu: new FakeNode('div') as unknown as HTMLElement,
        },
      ),
    )
    const anchor = byTag(li, 'a')[0]
    expect(anchor?.textContent).toBe('example.com/abc')
    expect(anchor?.attrs.href).toBe('#/links/abc')
    expect(li.textContent).toContain('example.com/path?x=1')
    expect(li.textContent).toContain('1 click')
    const copy = li.all().find((n) => n.attrs['aria-label'] === 'Copy short link')
    copy?.fire('click')
    await flush()
    expect(writeText).toHaveBeenCalledWith('https://example.com/abc')
  })

  it('shows 0 clicks for a link the stats job has not counted yet', () => {
    const li = node(
      linkRow(
        { ...link, clicks: undefined },
        {
          domain: 'example.com',
          timeZone: 'UTC',
          menu: new FakeNode('div') as unknown as HTMLElement,
        },
      ),
    )
    expect(li.textContent).toContain('0 clicks')
  })

  it('badges a link that is not active and links the owner', () => {
    const li = node(
      linkRow(
        { ...link, status: 'removed', clicks: undefined },
        {
          domain: 'example.com',
          timeZone: 'UTC',
          owner: { label: 'Sam', href: '#/members/sam' },
          menu: new FakeNode('div') as unknown as HTMLElement,
        },
      ),
    )
    expect(byTag(li, 'a').some((a) => a.attrs.href === '#/members/sam')).toBe(true)
    expect(li.textContent).not.toContain('click')
  })

  it('starts a removed link line with the date, not a dot', () => {
    const li = node(
      linkRow(
        { ...link, status: 'removed' },
        {
          domain: 'example.com',
          timeZone: 'UTC',
          menu: new FakeNode('div') as unknown as HTMLElement,
        },
      ),
    )
    const second = li.all().find((n) => (n.attrs.class ?? '').includes('mt-0.5 flex gap-x-1.5'))
    expect(second?.textContent.startsWith('·')).toBe(false)
  })
})

describe('emptyState', () => {
  it('shows the title, body and action', () => {
    const action = new FakeNode('a', 'New link')
    const box = node(
      emptyState('inbox', 'No links yet', 'Create one.', action as unknown as HTMLElement),
    )
    expect(byTag(box, 'h2')[0]?.textContent).toBe('No links yet')
    expect(box.textContent).toContain('Create one.')
    expect(box.all()).toContain(action)
  })
})

describe('pageHeader', () => {
  it('renders the back link, title, description and actions', () => {
    const action = new FakeNode('button', 'Save')
    const header = node(
      pageHeader({
        title: 'Link',
        description: 'Details',
        back: { href: '#/links', label: 'My links' },
        actions: [action as unknown as HTMLElement],
      }),
    )
    const back = byTag(header, 'a')[0]
    expect(back?.attrs.href).toBe('#/links')
    expect(back?.textContent).toBe('My links')
    expect(byTag(header, 'h1')[0]?.textContent).toBe('Link')
    expect(byTag(header, 'h1')[0]?.attrs.class).toContain('page-title')
    expect(header.textContent).toContain('Details')
    expect(header.all()).toContain(action)
  })

  it('has only the title when nothing else is given', () => {
    const header = node(pageHeader({ title: 'Plain' }))
    expect(header.textContent).toBe('Plain')
    expect(byTag(header, 'a')).toHaveLength(0)
  })
})

describe('statTiles', () => {
  it('renders one tile per entry with tone, icon and description', () => {
    const grid = node(
      statTiles(
        [
          { label: 'Clicks', value: '12', desc: 'last 30 days', icon: 'activity' },
          { label: 'Errors', value: '3', tone: 'error' },
        ],
        'grid grid-cols-2 gap-3',
      ),
    )
    expect(grid.attrs.class).toBe('grid grid-cols-2 gap-3')
    expect(grid.children).toHaveLength(2)
    expect(grid.children[0]?.textContent).toBe('Clicks12last 30 days')
    expect(grid.children[0]?.all().some((n) => n.tag === 'svg')).toBe(true)
    expect(grid.children[1]?.all().some((n) => n.attrs.class?.includes('text-error'))).toBe(true)
  })
})

describe('mountList', () => {
  interface Item {
    id: string
  }

  function mount(
    empty = new FakeNode('div', 'Nothing here'),
    onCounts?: (counts: Record<string, number>) => void,
  ) {
    const root = new FakeNode('div')
    mountList<Item>(root as unknown as HTMLElement, {
      endpoint: '/api/links',
      searchPlaceholder: 'Search links',
      noun: ['link', 'links'],
      renderRow: (item) => new FakeNode('li', item.id) as unknown as HTMLElement,
      empty: () => empty as unknown as HTMLElement,
      onSignedOut: () => undefined,
      onCounts,
    })
    return root
  }

  const rows = (root: FakeNode) => byTag(root, 'li').map((li) => li.textContent)

  it('renders the first page of rows and appends the next on Load more', async () => {
    apiMock
      .mockResolvedValueOnce({ status: 200, body: { items: [{ id: 'a' }], nextCursor: 'c1' } })
      .mockResolvedValueOnce({ status: 200, body: { items: [{ id: 'b' }] } })
    const root = mount()
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/links', expect.anything())
    expect(rows(root)).toEqual(['a'])
    button(root, 'Load more')?.fire('click')
    await flush()
    expect(apiMock).toHaveBeenLastCalledWith('/api/links?cursor=c1', expect.anything())
    expect(rows(root)).toEqual(['a', 'b'])
    expect(root.textContent).toContain('Showing 2 links')
    expect(button(root, 'Load more')).toBeUndefined()
  })

  it('passes the first page counts to onCounts', async () => {
    apiMock
      .mockResolvedValueOnce({
        status: 200,
        body: { items: [{ id: 'a' }], nextCursor: 'c1', counts: { unread: 2 } },
      })
      .mockResolvedValueOnce({ status: 200, body: { items: [{ id: 'b' }] } })
    const onCounts = vi.fn()
    const root = mount(undefined, onCounts)
    await flush()
    button(root, 'Load more')?.fire('click')
    await flush()
    expect(onCounts).toHaveBeenCalledTimes(1)
    expect(onCounts).toHaveBeenCalledWith({ unread: 2 })
  })

  it('keeps the last tab badges when a first page comes back without counts', async () => {
    apiMock
      .mockResolvedValueOnce({ status: 200, body: { items: [], counts: { active: 3 } } })
      .mockResolvedValueOnce({ status: 200, body: { items: [] } })
    const root = new FakeNode('div')
    mountList<Item>(root as unknown as HTMLElement, {
      endpoint: '/api/links',
      searchPlaceholder: 'Search links',
      noun: ['link', 'links'],
      renderRow: (item) => new FakeNode('li', item.id) as unknown as HTMLElement,
      empty: () => new FakeNode('div') as unknown as HTMLElement,
      onSignedOut: () => undefined,
      tabs: [{ href: '#/links', label: 'Active', countKey: 'active', active: true }],
      filter: { param: 'status', label: 'Status', options: [['paused', 'Paused']] },
    })
    await flush()
    expect(byTag(root, 'nav')[0]?.attrs.class).toContain('tabs-box')
    const badge = byTag(root, 'a')[0]?.children.find((n) => n.tag === 'span')
    expect([badge?.textContent, badge?.hidden]).toEqual(['3', false])
    const select = byTag(root, 'select')[0]!
    select.value = 'paused'
    select.fire('change')
    await flush()
    expect(apiMock).toHaveBeenLastCalledWith('/api/links?status=paused', expect.anything())
    expect([badge?.textContent, badge?.hidden]).toEqual(['3', false])
  })

  it('offers Keep searching when a batch is empty but has a cursor', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: { items: [], nextCursor: 'c1' } })
    const root = mount()
    await flush()
    expect(root.textContent).toContain('No matches in the items checked so far')
    expect(button(root, 'Keep searching')).toBeDefined()
  })

  it('shows the empty state when there is nothing at all', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: { items: [] } })
    const empty = new FakeNode('div', 'Nothing here')
    const root = mount(empty)
    await flush()
    expect(root.all()).toContain(empty)
  })

  it('puts the empty state inside the list card', async () => {
    apiMock.mockResolvedValueOnce({ status: 200, body: { items: [] } })
    const empty = new FakeNode('div', 'Nothing here')
    const root = mount(empty)
    await flush()
    const card = root.all().find((n) => n.children.includes(empty))
    expect(card?.attrs.class).toBe('card bg-base-100 border border-base-300')
  })
})

describe('copyButton', () => {
  it('tells the person when copying fails', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('no')) } })
    const doc = (globalThis as { document: { createElement: (tag: string) => FakeNode } }).document
    const created: FakeNode[] = []
    const make = doc.createElement
    doc.createElement = (tag) => {
      const n = make(tag)
      created.push(n)
      return n
    }
    node(copyButton('https://example.com/abc')).fire('click')
    await flush()
    expect(created.some((n) => n.textContent.includes("Couldn't copy"))).toBe(true)
  })
})

describe('noteLine', () => {
  it('shows the text with an info icon', () => {
    const line = node(noteLine('Counts update hourly.'))
    expect(line.textContent).toBe('Counts update hourly.')
    expect(line.children.some((n) => n.tag === 'svg')).toBe(true)
  })
})

describe('opensUp', () => {
  it('opens upward only when the menu does not fit below and there is more room above', () => {
    expect(opensUp(300, 100, 180)).toBe(false)
    expect(opensUp(120, 600, 180)).toBe(true)
    expect(opensUp(120, 80, 180)).toBe(false)
  })
})
