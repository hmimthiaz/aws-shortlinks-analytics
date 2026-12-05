import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../app/src/api.js'
import { clientOrigin, renderConnect } from '../app/src/connect-view.js'
import type { Me } from '../app/src/me.js'
import { asElement, button, byTag, FakeNode, flush, installFakeDom } from './helpers/fake-dom.js'

vi.mock('../app/src/api.js', () => ({ api: vi.fn() }))

const mocked = vi.mocked(api)
const assign = vi.fn()
const me = { email: 'a@example.com', domain: 'example.com', state: 'member' } as Me
const REQUEST = {
  status: 200,
  body: { clientName: 'Claude', clientDomain: 'claude.ai' },
}

const show = async (get: unknown, user: Me = me): Promise<FakeNode> => {
  installFakeDom('#/')
  assign.mockReset()
  vi.stubGlobal('location', { hash: '#/', assign })
  Object.assign(globalThis.document, { title: 'example.com' })
  mocked.mockReset()
  mocked.mockResolvedValueOnce(get as never)
  const page = new FakeNode('div')
  await renderConnect(asElement(page), 'req1', user)
  return page
}

afterEach(() => vi.unstubAllGlobals())

describe('clientOrigin', () => {
  it('names this computer for local hosts and the domain otherwise', () => {
    expect(clientOrigin('localhost')).toBe('On this computer')
    expect(clientOrigin('127.0.0.1')).toBe('On this computer')
    expect(clientOrigin('claude.ai')).toBe('From claude.ai')
  })
})

describe('renderConnect', () => {
  it('shows the headline, origin and email', async () => {
    const p = await show({ status: 200, body: { clientName: 'Claude', clientDomain: 'claude.ai' } })
    expect(p.textContent).toContain('Claude wants to manage your example.com links')
    expect(p.textContent).toContain('From claude.ai')
    expect(p.textContent).toContain('Signed in as a@example.com')
    expect(mocked).toHaveBeenCalledWith('/api/connect/req1')
  })

  it('says the app only sees your own links, without mentioning admin work', async () => {
    const p = await show({ status: 200, body: { clientName: 'Claude', clientDomain: 'claude.ai' } })
    expect(p.textContent).toContain('It only sees and changes your own links.')
    expect(p.textContent).not.toMatch(/admin/i)
  })

  it('renders a hostile client name as text', async () => {
    const p = await show({
      status: 200,
      body: { clientName: '<img src=x onerror=alert(1)>', clientDomain: 'x.io' },
    })
    expect(byTag(p, 'img')).toHaveLength(0)
    expect(p.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('posts approval and follows redirectTo', async () => {
    const p = await show(REQUEST)
    mocked.mockResolvedValueOnce({ status: 200, body: { redirectTo: 'https://claude.ai/cb' } })
    button(p, 'Allow')!.click()
    await flush()
    expect(mocked).toHaveBeenLastCalledWith('/api/connect/req1', {
      method: 'POST',
      body: { approve: true },
    })
    expect(assign).toHaveBeenCalledWith('https://claude.ai/cb')
  })

  it('posts denial', async () => {
    const p = await show(REQUEST)
    mocked.mockResolvedValueOnce({ status: 200, body: { redirectTo: 'https://claude.ai/cb?e=1' } })
    button(p, 'Deny')!.click()
    await flush()
    expect(mocked).toHaveBeenLastCalledWith('/api/connect/req1', {
      method: 'POST',
      body: { approve: false },
    })
  })

  it('shows the message on a 409 and re-enables the buttons', async () => {
    const p = await show(REQUEST)
    mocked.mockResolvedValueOnce({ status: 409, body: { error: 'x', message: 'Already decided.' } })
    button(p, 'Allow')!.click()
    await flush()
    expect(p.textContent).toContain('Already decided.')
    expect(byTag(p, 'button').every((b) => !b.disabled)).toBe(true)
  })

  it('says the request expired on a 404', async () => {
    const p = await show({ status: 404, body: { error: 'not_found' } })
    expect(p.textContent).toContain(
      'This request has expired. Go back to your app and connect again.',
    )
  })

  it('turns non-members away', async () => {
    const p = await show(REQUEST, { ...me, state: 'pending' })
    expect(p.textContent).toContain('Only members can connect apps.')
    expect(mocked).not.toHaveBeenCalled()
  })
})
