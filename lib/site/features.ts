import { qrMatrix, qrSvgText, qrUrl } from '../../src/shared/qr.js'
import type { HtmlValues } from '../site-bucket.js'
import { lucideIcon } from './icons.js'
import type { PageContext } from './sections.js'

const ROW_ONE_ART = 'bento-art md:h-56'
const ROW_TWO_ART = 'bento-art md:h-60 flex flex-col justify-center'

export function recheckCadence(days: number): string {
  if (days === 7) return 'weekly'
  if (days === 1) return 'every day'
  return `every ${days} days`
}

function editWording(hours: number): string {
  if (hours === 0) return 'Change where a link goes at any time'
  if (hours === 1) return 'Change where a link goes once an hour'
  return `Change where a link goes once every ${hours} hours`
}

function card(span: string, art: string, title: string, text: string): string {
  return `<article class="bento-card ${span}">
          ${art}
          <div class="bento-copy">
            <h3>${title}</h3>
            <p>${text}</p>
          </div>
        </article>`
}

function analyticsCard(siteName: string): string {
  const art = `<div class="${ROW_ONE_ART} flex flex-col justify-center" aria-hidden="true">
            <div class="text-xs uppercase tracking-widest text-base-content/50">Last 30 days · ${siteName}/k7f2qax</div>
            <div class="split-bar mt-4"><span class="split-h bar w-[76%]"></span><span class="flex-1"></span></div>
            <div class="mt-3 grid grid-cols-2 gap-4">
              <div>
                <div class="flex items-center gap-1.5 text-xs text-base-content/60"><i class="bar inline-block size-2 rounded-full"></i>Human clicks</div>
                <div class="text-3xl font-bold tracking-tight">1,284</div>
                <div class="text-xs text-base-content/60">human clicks counted</div>
              </div>
              <div>
                <div class="flex items-center gap-1.5 text-xs text-base-content/60"><i class="inline-block size-2 rounded-full bg-base-300"></i>Bots and previews</div>
                <div class="text-3xl font-bold tracking-tight text-base-content/40">402</div>
                <div class="text-xs text-base-content/60">bots and previews kept apart</div>
              </div>
            </div>
            <div class="mt-5 flex flex-wrap gap-2 text-xs">
              <span class="self-center text-base-content/50">Never counted as clicks:</span><span class="chip">LinkedIn previews</span><span class="chip">WhatsApp previews</span><span class="chip">search bots</span><span class="chip">curl</span>
            </div>
          </div>`
  return card(
    'md:col-span-4',
    art,
    'Click stats per link',
    "Human clicks by day, country, referrer and device. Recognized bots and link previews are counted separately. Pick 7, 30 or 90 days or a custom range of up to 400 days; days follow the site's time zone. Stats update four times a day.",
  )
}

function privacyCard(): string {
  const art = `<div class="${ROW_ONE_ART} flex flex-col justify-center font-mono text-xs leading-6" aria-hidden="true">
            <div class="text-base-content/50">click log</div>
            <div class="log-line"><span class="text-base-content/50">time</span> 14:02:31</div>
            <div class="log-line"><span class="text-base-content/50">country</span> AE</div>
            <div class="log-line"><span class="text-base-content/50">referrer</span> linkedin.com</div>
            <div class="log-line"><span class="text-base-content/50">ip</span> <span class="redact">94.200.18.7</span> <span class="badge badge-sm">never stored</span></div>
            <div class="log-line"><span class="text-base-content/50">cookies</span> none</div>
          </div>`
  return card(
    'md:col-span-2',
    art,
    'No IP addresses stored',
    "No IP addresses, only the referring site's domain, and no cookies on redirects.",
  )
}

function checkCard(span: string, cadence: string): string {
  const art = `<div class="${ROW_TWO_ART}" aria-hidden="true">
            <div class="check-flow space-y-2 text-xs">
              <div class="step-row"><span class="dot"></span><span class="font-mono">example.com/spring</span></div>
              <div class="step-row"><span class="dot"></span>Redirects followed<span class="ml-auto text-base-content/50">2 hops</span></div>
              <div class="step-row"><span class="dot"></span>Google Web Risk</div>
              <div class="step-row"><span class="dot"></span>Blocklist</div>
              <div class="step-row ok"><span class="dot"></span><b>Live</b><span class="ml-auto text-base-content/50">re-checked ${cadence}</span></div>
            </div>
          </div>`
  return card(
    span,
    art,
    'Every link checked',
    `Redirects are followed and every destination is checked with Google Web Risk and a blocklist, when a link is made or edited and again ${cadence} while it's being clicked.`,
  )
}

function inviteCard(span: string, invitesEnabled: boolean, siteName: string): string {
  const pill = invitesEnabled
    ? `<div class="invite-pill mt-4">${lucideIcon('mail', 'size-3.5')}sara@example.com invited you to ${siteName}</div>`
    : ''
  const art = `<div class="${ROW_TWO_ART} items-center" aria-hidden="true">
            <div class="flex -space-x-3">
              <span class="av bg-neutral-700">S</span><span class="av bg-neutral-500">M</span><span class="av bg-neutral-400">A</span><span class="av bg-neutral-950">R</span><span class="av av-new">+</span>
            </div>
            ${pill}
          </div>`
  const text = invitesEnabled
    ? 'Members invite people they know, or you sign in and ask; the admin reviews every request.'
    : 'Only members can sign in. Joining is currently closed.'
  return card(span, art, 'Invite-only', text)
}

function campaignCard(span: string, siteName: string): string {
  const art = `<div class="${ROW_TWO_ART} gap-2 font-mono text-xs" aria-hidden="true">
            <div class="url-box">${siteName}/m3xw9pe<span class="utm">?utm_source=newsletter</span></div>
            <div class="flex justify-center text-base-content/40"><span class="flow-arrow">${lucideIcon('arrow-down', 'size-4')}</span></div>
            <div class="url-box">example.org/launch<span class="utm">?utm_source=newsletter</span></div>
          </div>`
  return card(
    span,
    art,
    'Campaign-ready',
    'Standard UTM tags on a short link pass through to the destination.',
  )
}

function controlCard(editCooldownHours: number, html: HtmlValues): string {
  const recovery = html.DELETED_LINK_RECOVERY_DAYS
  const art = `<div class="bento-art grid content-center gap-2 sm:grid-cols-2" aria-hidden="true">
            <div class="ctrl">${lucideIcon('pencil', 'size-4')}<div><b>Edit</b><span>New destination, same link</span></div></div>
            <div class="ctrl"><span class="toggle-demo"><i></i></span><div><b>Pause</b><span>Switch it off, keep it</span></div></div>
            <div class="ctrl">${lucideIcon('trash-2', 'size-4')}<div><b>Delete</b><span>Off your list, not gone yet</span></div></div>
            <div class="ctrl">${lucideIcon('undo-2', 'size-4')}<div><b>Restore</b><span>Within ${recovery}</span></div></div>
          </div>`
  return card(
    'md:col-span-4',
    art,
    'Yours to control',
    `${editWording(editCooldownHours)}, pause it, or delete it and restore it within ${recovery}.`,
  )
}

function qrCard(domain: string): string {
  const qr = qrSvgText(qrMatrix(qrUrl(domain, 'k7f2qax')), 160)
  const art = `<div class="bento-art flex items-center justify-center" aria-hidden="true">
            ${qr}
          </div>`
  return card(
    'md:col-span-2',
    art,
    'QR codes',
    'Every link has a QR code. Download it as PNG or SVG; scans count as clicks.',
  )
}

function aiCard(siteName: string): string {
  const art = `<div class="bento-art flex flex-col justify-center gap-3 text-sm" aria-hidden="true">
            <div class="chip self-start">Make a short link for example.org/launch</div>
            <div class="url-box self-end">Done: ${siteName}/m3xw9pe</div>
          </div>`
  return card(
    'bento-wide md:col-span-6',
    art,
    'Works with your AI',
    'Members can connect Claude, ChatGPT, Cursor and other MCP apps to create links and check clicks. <a class="link" href="/mcp">How it works</a>',
  )
}

export function renderFeatures(ctx: PageContext): string {
  const { invitesEnabled, passUtmTags, limits } = ctx.values
  const siteName = ctx.html.SITE_NAME
  const rowTwoSpan = passUtmTags ? 'md:col-span-2' : 'md:col-span-3'
  const cards = [
    analyticsCard(siteName),
    privacyCard(),
    checkCard(rowTwoSpan, recheckCadence(limits.recheckIntervalDays)),
    inviteCard(rowTwoSpan, invitesEnabled, siteName),
    passUtmTags ? campaignCard(rowTwoSpan, siteName) : '',
    controlCard(limits.editCooldownHours, ctx.html),
    qrCard(ctx.values.domain),
    ctx.values.mcp ? aiCard(siteName) : '',
  ]
  return `<section id="features" class="mx-auto max-w-6xl scroll-mt-20 px-4 py-16">
      <div class="mx-auto max-w-2xl text-center">
        <p class="text-sm font-semibold uppercase tracking-widest text-base-content/50">Features</p>
        <h2 class="mt-2 text-4xl font-bold tracking-tight">Everything a short link should do. Nothing creepy.</h2>
        <p class="mt-4 text-base-content/70">Built for people who share links in public and want to know what happened next, without tracking the people who clicked.</p>
      </div>
      <div class="bento mt-14 grid gap-4 md:grid-cols-6">
        ${cards.filter(Boolean).join('\n        ')}
      </div>
    </section>`
}
