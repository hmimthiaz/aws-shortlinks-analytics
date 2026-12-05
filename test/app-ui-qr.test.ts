import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QR_QUIET, qrMatrix, qrSvgText } from '../src/shared/qr.js'
import { openQrDialog, qrPngScale, qrSvg } from '../app/src/ui/qr.js'

const LINK = 'https://example.com/abc'

describe('qrMatrix', () => {
  it('is square with 25 modules', () => {
    const m = qrMatrix(LINK)
    expect(m.length).toBe(25)
    for (const row of m) expect(row.length).toBe(m.length)
  })

  it('has a dark finder pattern border top-left', () => {
    const m = qrMatrix(LINK)
    for (let i = 0; i < 7; i++) {
      expect(m[0]![i]).toBe(true)
      expect(m[6]![i]).toBe(true)
      expect(m[i]![0]).toBe(true)
      expect(m[i]![6]).toBe(true)
    }
  })

  it('is deterministic', () => {
    expect(qrMatrix(LINK)).toEqual(qrMatrix(LINK))
  })
})

describe('qrPngScale', () => {
  it('targets about 1,000 px', () => {
    expect(qrPngScale(25)).toBe(31)
    expect(qrPngScale(33)).toBe(25)
  })
})

describe('qrSvgText', () => {
  it('includes the viewBox, colours and one segment per dark module', () => {
    const m = qrMatrix(LINK)
    const n = m.length
    const text = qrSvgText(m, 1024)
    expect(text).toContain(`viewBox="0 0 ${n + QR_QUIET * 2} ${n + QR_QUIET * 2}"`)
    expect(text).toContain('fill="#fff"')
    expect(text).toContain('fill="#000"')
    const dark = m.flat().filter(Boolean).length
    expect(text.match(/M\d+ \d+h1v1h-1z/g)?.length).toBe(dark)
  })
})

class FakeNode {
  children: FakeNode[] = []
  attrs: Record<string, string> = {}
  listeners: Record<string, (() => void)[]> = {}
  calls: string[] = []
  isConnected = true
  own = ''
  width = 0
  height = 0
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
    this.children.push(...nodes)
  }
  appendChild(node: FakeNode): void {
    this.children.push(node)
  }
  remove(): void {
    this.isConnected = false
  }
  showModal(): void {
    this.calls.push('showModal')
  }
  click(): void {
    this.calls.push('click')
  }
  focus(): void {
    this.calls.push('focus')
  }
  querySelector(): null {
    return null
  }
  getContext(): unknown {
    return { fillStyle: '', fillRect: () => undefined }
  }
  toBlob(resolve: (blob: Blob) => void): void {
    resolve(new Blob(['png']))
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
}

describe('qr DOM', () => {
  const original = (globalThis as { document?: unknown }).document
  let body: FakeNode
  let created: FakeNode[]

  beforeEach(() => {
    body = new FakeNode('body')
    created = []
    const make = (tag: string) => {
      const n = new FakeNode(tag)
      created.push(n)
      return n
    }
    ;(globalThis as { document?: unknown }).document = {
      createElement: make,
      createElementNS: (_ns: string, tag: string) => make(tag),
      createTextNode: (text: string) => new FakeNode('#text', text),
      body,
      activeElement: null,
    }
  })

  afterEach(() => {
    ;(globalThis as { document?: unknown }).document = original
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  it('qrSvg sets the viewBox and one path segment per dark module', () => {
    const m = qrMatrix(LINK)
    const total = m.length + QR_QUIET * 2
    const svg = qrSvg(m, 224, 'QR code') as unknown as FakeNode
    expect(svg.attrs.viewBox).toBe(`0 0 ${total} ${total}`)
    expect(svg.attrs.width).toBe('224')
    expect(svg.attrs['aria-label']).toBe('QR code')
    const path = svg.children.find((n) => n.tag === 'path')
    const dark = m.flat().filter(Boolean).length
    expect(path?.attrs.d?.match(/M\d+ \d+h1v1h-1z/g)?.length).toBe(dark)
  })

  it('openQrDialog shows the code with PNG, SVG and Copy buttons named after the link', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:qr')
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined)
    openQrDialog('example.com', 'abc')
    const dialog = body.children.find((n) => n.tag === 'dialog')
    expect(dialog?.calls).toContain('showModal')
    expect(dialog?.textContent).toContain('example.com/abc')
    const buttons = dialog?.all().filter((n) => n.tag === 'button') ?? []
    const find = (label: string) => buttons.find((b) => b.textContent === label)

    find('SVG')?.fire('click')
    find('PNG')?.fire('click')
    await flush()
    const downloads = created.filter((n) => n.tag === 'a' && n.attrs.download)
    expect(downloads.map((a) => a.attrs.download)).toEqual([
      'example.com-abc.svg',
      'example.com-abc.png',
    ])
    expect(downloads.every((a) => a.calls.includes('click'))).toBe(true)

    find('Copy link')?.fire('click')
    await flush()
    expect(writeText).toHaveBeenCalledWith('https://example.com/abc')
  })
})
