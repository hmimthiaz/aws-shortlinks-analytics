import { escapeHtml } from './html.js'
import { HEART_SVG, SOCIAL_LABELS, flagSvg, githubMark, lucideIcon, socialIcon } from './icons.js'
import { formatInline } from './inline.js'
import type { PageContext } from './sections.js'

const NOTE_TOKEN = /\{(heart|flag:[a-z]{2})\}/

function wordmark(ctx: PageContext): string {
  return `${ctx.html.SITE_LABEL}<span class="text-base-content/50">${ctx.html.SITE_TLD}</span>`
}

function navLinks(ctx: PageContext): string {
  const item = (href: string, label: string, file?: string): string => {
    const current = file !== undefined && ctx.file === file
    const attrs = current ? ' class="font-semibold" aria-current="page"' : ''
    return `<li><a href="${href}"${attrs}>${label}</a></li>`
  }
  return [
    item('/#features', 'Features'),
    ctx.values.mcp ? item('/mcp', 'AI apps', 'mcp.html') : '',
    item('/about', 'About', 'about.html'),
    item('/contact', 'Contact', 'contact.html'),
  ].join('')
}

export function renderHeader(ctx: PageContext): string {
  const { APP_URL, SOURCE_URL } = ctx.html
  const invite = ctx.values.invitesEnabled
    ? `<li><a href="${APP_URL}">Request an invite</a></li>`
    : ''
  return `<div class="sticky top-0 z-40 border-b border-base-300/70 bg-base-100/80 backdrop-blur">
      <div class="navbar mx-auto max-w-6xl px-4">
        <div class="navbar-start gap-2">
          <div class="dropdown md:hidden">
            <div tabindex="0" role="button" aria-label="Menu" class="btn btn-ghost btn-sm btn-square max-sm:size-10">${lucideIcon('menu', 'size-5')}</div>
            <ul tabindex="0" class="menu dropdown-content z-50 mt-3 w-52 rounded-box bg-base-100 p-2 shadow">${navLinks(ctx)}<li><a href="${SOURCE_URL}">GitHub</a></li>${invite}</ul>
          </div>
          <a href="/" class="flex items-center gap-2 text-xl font-bold tracking-tight">
            <span class="grid size-8 place-items-center rounded-lg bg-neutral text-neutral-content">${lucideIcon('link-2', 'size-4')}</span>
            <span>${wordmark(ctx)}</span>
          </a>
        </div>
        <div class="navbar-center hidden md:flex"><ul class="menu menu-horizontal gap-1 px-1">${navLinks(ctx)}</ul></div>
        <div class="navbar-end gap-2">
          <a href="${SOURCE_URL}" class="btn btn-ghost btn-sm hidden sm:inline-flex">${githubMark('size-4')}GitHub</a>
          <a href="${APP_URL}" class="btn btn-primary btn-sm px-4">Sign in</a>
        </div>
      </div>
    </div>`
}

export function renderFooterNote(note: string): string {
  return note
    .split(NOTE_TOKEN)
    .map((part, index) => {
      if (index % 2 === 0) return formatInline(part)
      if (part === 'heart') return HEART_SVG
      try {
        return flagSvg(part.slice('flag:'.length))
      } catch (error) {
        throw new Error(`footerNote: ${error instanceof Error ? error.message : String(error)}`, {
          cause: error,
        })
      }
    })
    .join('')
}

function socialLinks(ctx: PageContext): string {
  const socials = ctx.values.site.content.operator?.socials
  if (!socials) return ''
  const links = socials
    .map(({ network, url }) => {
      const label = SOCIAL_LABELS[network]
      return `<a href="${escapeHtml(url)}" rel="me" class="btn btn-ghost btn-xs btn-square max-sm:size-10 text-base-content/60 hover:text-base-content" aria-label="${label}" title="${label}">${socialIcon(network, 'size-4')}</a>`
    })
    .join('')
  return `<span class="flex gap-0.5">${links}</span>`
}

export function renderFooter(ctx: PageContext): string {
  const { googleAnalyticsId, site } = ctx.values
  const { APP_URL, SOURCE_URL, DEPLOY_GUIDE_URL, YEAR, SITE_NAME } = ctx.html
  const cookies =
    ctx.indexed && googleAnalyticsId
      ? '<li><button type="button" class="link link-hover" data-cookie-settings>Cookie settings</button></li>'
      : ''
  const aiApps = ctx.values.mcp ? '<li><a class="link link-hover" href="/mcp">AI apps</a></li>' : ''
  const noteText = site.content.footerNote
  const note =
    noteText === undefined ? '' : ` <span aria-hidden="true">·</span> ${renderFooterNote(noteText)}`
  return `<footer class="mt-24 border-t border-base-300 bg-base-200">
      <div class="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:grid-cols-2 md:grid-cols-4">
        <div class="space-y-3">
          <a href="/" class="flex items-center gap-2 text-lg font-bold tracking-tight max-sm:min-h-10">
            <span class="grid size-7 place-items-center rounded-lg bg-primary text-primary-content">${lucideIcon('link-2', 'size-4')}</span>
            <span>${wordmark(ctx)}</span></a>
          <p class="text-sm text-base-content/70">Short links, by invitation. With click analytics that respect visitors.</p>
        </div>
        <div><h3 class="footer-title text-xs">Product</h3><ul class="space-y-2 text-sm">
          <li><a class="link link-hover" href="/#features">Features</a></li>
          ${aiApps}
          <li><a class="link link-hover" href="/#how">How to join</a></li>
          <li><a class="link link-hover" href="${APP_URL}">Sign in</a></li></ul></div>
        <div><h3 class="footer-title text-xs">Project</h3><ul class="space-y-2 text-sm">
          <li><a class="link link-hover" href="/about">About</a></li>
          <li><a class="link link-hover" href="${SOURCE_URL}">Source on GitHub</a></li>
          <li><a class="link link-hover" href="${DEPLOY_GUIDE_URL}">Run your own</a></li>
          <li><a class="link link-hover" href="/contact">Contact</a></li></ul></div>
        <div><h3 class="footer-title text-xs">Legal</h3><ul class="space-y-2 text-sm">
          <li><a class="link link-hover" href="/privacy">Privacy</a></li>
          <li><a class="link link-hover" href="/terms">Terms</a></li>
          ${cookies}</ul></div>
      </div>
      <div class="border-t border-base-300">
        <div class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-5 text-xs text-base-content/60">
          <span class="footer-note flex flex-wrap items-center gap-x-1.5">© ${YEAR} ${SITE_NAME}${note}</span>
          <span class="flex flex-wrap items-center gap-4">${socialLinks(ctx)}<span class="flex items-center gap-2">${lucideIcon('scale', 'size-3.5')}Open source, MIT licence</span></span>
        </div>
      </div>
    </footer>`
}
