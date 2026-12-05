import { afterEach, describe, expect, it, vi } from 'vitest'
import { showMissingId, showSignIn, showUnavailable } from '../app/src/welcome-view.js'
import { asElement, button, byTag, FakeNode, installFakeDom } from './helpers/fake-dom.js'

vi.mock('../app/src/api.js', () => ({ api: vi.fn() }))

const page = (): FakeNode => {
  installFakeDom('#/')
  Object.assign(globalThis.document, { title: 'example.com' })
  return new FakeNode('div')
}

const signIn = (opts: { invited: boolean; failed: boolean; loginHref?: string }): FakeNode => {
  const p = page()
  showSignIn(asElement(p), opts)
  return p
}

const hasClass = (n: FakeNode, name: string): boolean =>
  (n.attrs.class ?? '').split(' ').includes(name)

afterEach(() => vi.unstubAllGlobals())

describe('the Google button', () => {
  it('links to the login route with the G logo', () => {
    const g = byTag(signIn({ invited: false, failed: false }), 'a').find((a) =>
      hasClass(a, 'gbtn'),
    )!
    expect(g.attrs.href).toBe('/api/auth/login')
    expect(byTag(g, 'svg')).toHaveLength(1)
    expect(byTag(g, 'path')).toHaveLength(4)
    expect(g.textContent).toBe('Sign in with Google')
  })

  it('links to the given login href', () => {
    const loginHref = `/api/auth/login?return=%2Fconnect%3Frequest%3D${'r'.repeat(22)}`
    const g = byTag(signIn({ invited: false, failed: false, loginHref }), 'a').find((a) =>
      hasClass(a, 'gbtn'),
    )!
    expect(g.attrs.href).toBe(loginHref)
  })
})

describe('showSignIn', () => {
  it('greets with the headline, intro and a Google button', () => {
    const p = signIn({ invited: false, failed: false })
    expect(p.textContent).toContain('Hello there.')
    expect(p.textContent).toContain('Good to see you.')
    expect(p.textContent).toContain(
      "Sign in to make short links that are checked for safety and counted without storing anyone's IP address.",
    )
    expect(p.textContent).not.toMatch(/who's clicking/)
    expect(p.textContent).toContain('New here? Sign in and ask to join.')
    expect(p.textContent).toContain('The admin reviews every request.')
    const g = byTag(p, 'a').find((a) => hasClass(a, 'gbtn'))
    expect(g?.attrs.href).toBe('/api/auth/login')
    const what = byTag(p, 'a').find((a) => a.textContent === 'What is example.com?')
    expect(what?.attrs.href).toBe('https://example.com/')
    expect(p.all().some((n) => hasClass(n, 'calm'))).toBe(false)
  })

  it('welcomes an invited visitor', () => {
    const t = signIn({ invited: true, failed: false }).textContent
    expect(t).toContain("You've got an invite")
    expect(t).toContain('Welcome')
    expect(t).toContain('aboard.')
    expect(t).toContain(
      "You're one step in. Sign in with the Google account your invite was sent to, and your account is ready.",
    )
    expect(t).not.toContain('What is example.com?')
  })

  it('shows the failed alert', () => {
    const p = signIn({ invited: false, failed: true })
    const alert = p.all().find((n) => n.attrs.role === 'alert')
    expect(alert?.textContent).toBe("That sign-in didn't go through. Give it another try.")
    expect(p.textContent).toContain('Hello there.')
  })

  it('still shows the failed alert to an invited visitor', () => {
    const p = signIn({ invited: true, failed: true })
    expect(p.all().find((n) => n.attrs.role === 'alert')?.textContent).toBe(
      "That sign-in didn't go through. Give it another try.",
    )
    expect(p.textContent).toContain('aboard.')
  })

  it('keeps Privacy and Terms at the bottom', () => {
    const links = byTag(signIn({ invited: false, failed: false }), 'a').map((a) => a.attrs.href)
    expect(links).toContain('https://example.com/privacy')
    expect(links).toContain('https://example.com/terms')
  })
})

describe('showUnavailable', () => {
  it('says be right back with a Reload button, calm', () => {
    const p = page()
    showUnavailable(asElement(p))
    expect(p.textContent).toContain('Be right back.')
    expect(p.textContent).toContain("example.com isn't answering right now. Try again in a minute.")
    expect(button(p, 'Reload')).toBeDefined()
    expect(p.all().some((n) => hasClass(n, 'calm'))).toBe(true)
  })
})

describe('showMissingId', () => {
  it('asks to sign out and sign in again, calm', () => {
    const p = page()
    showMissingId(asElement(p))
    expect(p.textContent).toContain("Let's try that again.")
    expect(p.textContent).toContain('Something was missing from your Google sign-in.')
    expect(button(p, 'Sign out')).toBeDefined()
    expect(p.all().some((n) => hasClass(n, 'calm'))).toBe(true)
  })
})
