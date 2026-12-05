import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Me } from '../app/src/me.js'
import {
  asElement,
  button,
  byTag,
  flush,
  installFakeDom,
  type FakeNode,
} from './helpers/fake-dom.js'

const apiMock = vi.hoisted(() => vi.fn())
const toastMock = vi.hoisted(() => vi.fn())
const badgeMock = vi.hoisted(() => vi.fn())
vi.mock('../app/src/api.js', () => ({ api: apiMock }))
vi.mock('../app/src/ui/toast.js', () => ({ toast: toastMock }))

vi.mock('../app/src/shell.js', () => ({ showUnreadMessages: badgeMock }))

const { renderAdminMessages } = await import('../app/src/admin-messages-view.js')

const me = {
  email: 'admin@example.com',
  name: 'Admin',
  googleSub: 'sub-1',
  state: 'member',
  isAdmin: true,
  settings: { timeZone: 'UTC' },
} as unknown as Me

const BASE = {
  receivedAt: '2026-12-01T10:00:00Z',
  expiresAt: '2027-03-01T10:00:00Z',
  name: 'Sam',
  email: 'sam@example.com',
}
const UNREAD = {
  ...BASE,
  id: 'm1',
  topic: 'question',
  message: 'Hello <b>there</b>',
  read: false,
}
const HARM = {
  ...BASE,
  id: 'm2',
  topic: 'harm',
  message: 'Bad link',
  shortLink: 'https://example.com/k7f2qax',
  score: 0.9,
  read: true,
}

let root: FakeNode
let body: FakeNode
const onSignedOut = vi.fn()

async function mount(items: object[], unread = 0): Promise<void> {
  apiMock.mockResolvedValueOnce({ status: 200, body: { items, counts: { unread } } })
  await renderAdminMessages(asElement(root), {
    me,
    route: { name: 'adminMessages' },
    onSignedOut,
  })
  await flush()
}

const methodCalls = (method: string): unknown[][] =>
  (apiMock.mock.calls as [string, { method?: string }?][]).filter(([, o]) => o?.method === method)

const listed = (unread: number) => ({ status: 200, body: { items: [], counts: { unread } } })

const meCalls = (): unknown[][] => apiMock.mock.calls.filter(([path]) => path === '/api/me')

const rowButton = (): FakeNode | undefined =>
  byTag(root, 'button').find((b) => b.attrs.title === 'Read in full')

beforeEach(() => {
  ;({ root, body } = installFakeDom('#/admin/messages'))
  apiMock.mockReset()
  toastMock.mockReset()
  badgeMock.mockReset()
  onSignedOut.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('renderAdminMessages', () => {
  it('marks unread rows and shows the topic label', async () => {
    await mount([UNREAD])
    expect(root.all().some((n) => n.attrs['aria-label'] === 'Unread')).toBe(true)
    expect(root.textContent).toContain('Question')
    expect(root.textContent).toContain('sam@example.com')
  })

  it('sets the sidebar badge from the list counts', async () => {
    await mount([UNREAD], 4)
    expect(badgeMock).toHaveBeenCalledWith(4)
  })

  it('shows the full message as text and marks it read once', async () => {
    await mount([UNREAD], 1)
    apiMock.mockResolvedValueOnce({ status: 200, body: {} }).mockResolvedValueOnce(listed(0))
    rowButton()?.fire('click')
    await flush()
    const dialog = byTag(body, 'dialog')[0] as FakeNode
    expect(dialog.textContent).toContain('Hello <b>there</b>')
    expect(byTag(dialog, 'b')).toHaveLength(0)
    expect(dialog.all().some((n) => n.attrs.href === 'mailto:sam@example.com')).toBe(true)
    const patches = methodCalls('PATCH')
    expect(patches).toEqual([['/api/admin/messages/m1', { method: 'PATCH', body: { read: true } }]])
    expect(badgeMock).toHaveBeenLastCalledWith(0)
    expect(meCalls()).toHaveLength(0)
  })

  it('links an offensive or fake name report to its page', async () => {
    await mount([{ ...HARM, topic: 'misuse' }])
    rowButton()?.fire('click')
    const dialog = byTag(body, 'dialog')[0] as FakeNode
    const link = byTag(dialog, 'a').find((a) => a.textContent === 'Open link page')
    expect(link?.attrs.href).toBe('#/links/k7f2qax')
  })

  it('links a harmful-link report to its page', async () => {
    await mount([HARM])
    rowButton()?.fire('click')
    const dialog = byTag(body, 'dialog')[0] as FakeNode
    expect(dialog.textContent).toContain('Score 0.9')
    const link = byTag(dialog, 'a').find((a) => a.textContent === 'Open link page')
    expect(link?.attrs.href).toBe('#/links/k7f2qax')
    expect(apiMock).toHaveBeenCalledTimes(1)
  })

  it('opens a message whose short link is not a full address', async () => {
    await mount([{ ...HARM, shortLink: 'example.com/k7f2qax' }])
    rowButton()?.fire('click')
    const dialog = byTag(body, 'dialog')[0] as FakeNode
    expect(dialog.textContent).toContain('Bad link')
    expect(byTag(dialog, 'a').some((a) => a.textContent === 'Open link page')).toBe(false)
  })

  it('marks a message unread', async () => {
    await mount([HARM])
    rowButton()?.fire('click')
    const dialog = byTag(body, 'dialog')[0] as FakeNode
    apiMock.mockResolvedValueOnce({ status: 200, body: {} }).mockResolvedValueOnce(listed(1))
    button(dialog, 'Mark unread')?.fire('click')
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/admin/messages/m2', {
      method: 'PATCH',
      body: { read: false },
    })
    expect(badgeMock).toHaveBeenLastCalledWith(1)
    expect(meCalls()).toHaveLength(0)
  })

  it('deletes only after confirmation', async () => {
    await mount([HARM])
    rowButton()?.fire('click')
    const dialog = byTag(body, 'dialog')[0] as FakeNode
    button(dialog, 'Delete')?.fire('click')
    expect(methodCalls('DELETE')).toHaveLength(0)
    const confirm = byTag(body, 'dialog')[1] as FakeNode
    apiMock.mockResolvedValueOnce({ status: 204, body: null }).mockResolvedValueOnce(listed(0))
    button(confirm, 'Delete')?.fire('click')
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/admin/messages/m2', { method: 'DELETE' })
    expect(toastMock).toHaveBeenCalledWith('Message deleted.', 'success')
    expect(badgeMock).toHaveBeenLastCalledWith(0)
    expect(meCalls()).toHaveLength(0)
  })
})
