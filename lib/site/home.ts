import { lucideIcon } from './icons.js'
import { formatInline } from './inline.js'
import { JOINING_CLOSED } from './copy.js'
import type { PageContext } from './sections.js'

const GOOGLE_G =
  '<svg class="size-5" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>'

const DEFAULTS = {
  badge: 'Invite-only · Private by design',
  headline: 'Short links with',
  headlineAccent: 'real click analytics.',
  intro:
    "A members-only link shortener. Every link is made by an approved member, checked before it goes live, and counted without storing anyone's IP address.",
}

export function renderHero(ctx: PageContext): string {
  const { invitesEnabled, site } = ctx.values
  const appUrl = ctx.html.APP_URL
  const text = (key: keyof typeof DEFAULTS): string =>
    formatInline(site.content.home?.[key] ?? DEFAULTS[key])
  const invite = invitesEnabled
    ? `<a href="${appUrl}" class="btn btn-primary btn-lg">${lucideIcon('mail-plus', 'size-5')}Request an invite</a>`
    : ''
  const subline = invitesEnabled
    ? 'Already a member? Sign in. Not yet? Ask a member for an invite, or request one.'
    : JOINING_CLOSED
  return `<div class="hero-glow" aria-hidden="true"></div>
      <div class="grid-bg absolute inset-0" aria-hidden="true"></div>
      <div class="relative mx-auto max-w-6xl px-4 pt-20 pb-10 text-center max-sm:pt-14">
        <span class="badge badge-outline gap-2 py-3">${lucideIcon('lock', 'size-3')}${text('badge')}</span>
        <h1 class="mx-auto mt-6 max-w-3xl text-5xl font-extrabold tracking-tight text-balance sm:text-6xl">
          <span class="ink-text">${text('headline')}</span><br /><span class="sunset-text">${text('headlineAccent')}</span>
        </h1>
        <p class="mx-auto mt-5 max-w-xl text-lg text-base-content/70 text-pretty">${text('intro')}</p>
        <div class="mt-8 flex flex-wrap justify-center gap-3">
          ${invite}
          <a href="${appUrl}" class="btn btn-outline btn-lg">${GOOGLE_G}Sign in with Google</a>
        </div>
        <p class="mt-4 text-sm text-base-content/60">${subline}</p>
      </div>`
}

export function renderClosing(ctx: PageContext): string {
  const { invitesEnabled, site } = ctx.values
  const headline = formatInline(
    site.content.home?.closingHeadline ?? 'Got an invite? Sign in to start.',
  )
  const subline = invitesEnabled
    ? 'No invite yet? Sign in and ask to join; the admin reviews every request.'
    : JOINING_CLOSED
  return `<div class="mx-auto max-w-6xl px-4 pt-24 text-center">
        <h2 class="text-4xl font-bold tracking-tight text-balance">${headline}</h2>
        <p class="mt-3 text-base-content/70">${subline}</p>
        <div class="mt-7 flex justify-center">
          <a href="${ctx.html.APP_URL}" class="btn btn-primary btn-lg">${GOOGLE_G}Sign in with Google</a>
        </div>
      </div>`
}
