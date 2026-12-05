import { h } from './dom.js'
import { centredPage, signOutButton } from './shell.js'

const SVG = 'http://www.w3.org/2000/svg'

const G_PATHS: [string, string][] = [
  [
    '#FFC107',
    'M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z',
  ],
  [
    '#FF3D00',
    'm6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z',
  ],
  [
    '#4CAF50',
    'M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z',
  ],
  [
    '#1976D2',
    'M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z',
  ],
]

function googleLogo(): SVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 48 48')
  svg.setAttribute('aria-hidden', 'true')
  for (const [fill, d] of G_PATHS) {
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute('fill', fill)
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

function googleButton(href = '/api/auth/login'): HTMLAnchorElement {
  return h('a', { href, class: 'gbtn' }, googleLogo(), 'Sign in with Google') as HTMLAnchorElement
}

function lead(text: string): HTMLElement {
  return h('p', { class: 'lead' }, text)
}

function failedAlert(): HTMLElement {
  return h(
    'div',
    { role: 'alert', class: 'alert alert-error alert-soft w-full text-left' },
    "That sign-in didn't go through. Give it another try.",
  )
}

export function showSignIn(
  page: HTMLElement,
  opts: { invited: boolean; failed: boolean; loginHref?: string },
): void {
  if (opts.invited) {
    const body = centredPage(page, {
      headline: { ink: 'Welcome', sunset: 'aboard.' },
      pill: "✉️ You've got an invite",
    })
    if (opts.failed) body.append(failedAlert())
    body.append(
      lead(
        "You're one step in. Sign in with the Google account your invite was sent to, and your account is ready.",
      ),
      googleButton(opts.loginHref),
    )
    return
  }
  const body = centredPage(page, {
    headline: { ink: 'Hello there.', sunset: 'Good to see you.' },
    about: !opts.failed,
  })
  if (opts.failed) {
    body.append(failedAlert())
  } else {
    body.append(
      lead(
        "Sign in to make short links that are checked for safety and counted without storing anyone's IP address. New here? Sign in and ask to join. The admin reviews every request.",
      ),
    )
  }
  body.append(googleButton(opts.loginHref))
}

export function showUnavailable(page: HTMLElement): void {
  const domain = document.title
  const reload = h('button', { type: 'button', class: 'btn btn-primary w-full' }, 'Reload')
  reload.addEventListener('click', () => {
    location.reload()
  })
  centredPage(page, { headline: { ink: 'Be right back.' }, calm: true }).append(
    lead(`${domain} isn't answering right now. Try again in a minute.`),
    reload,
  )
}

export function showMissingId(page: HTMLElement): void {
  centredPage(page, { headline: { ink: "Let's try that again." }, calm: true }).append(
    lead(
      'Something was missing from your Google sign-in. Sign out, then sign in again and it should sort itself out.',
    ),
    signOutButton('btn btn-primary w-full'),
  )
}
