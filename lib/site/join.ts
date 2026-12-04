import { JOINING_CLOSED } from './copy.js'
import type { PageContext } from './sections.js'

const ART_KEY =
  '<circle cx="52" cy="60" r="26"/><circle cx="52" cy="60" r="10"/><path d="M78 60h62M118 60v16M132 60v11"/><circle cx="52" cy="60" r="38" stroke-dasharray="3 6"/>'
const ART_ENVELOPE =
  '<rect x="30" y="50" width="100" height="58" rx="6"/><path d="M30 56l50 30 50-30"/><rect x="46" y="16" width="68" height="50" rx="4"/><path d="M58 30h44M58 40h44M58 50h28"/>'
const ART_DOOR =
  '<path d="M44 108V16h60v92"/><path d="M44 16l40 12v88l-40-8"/><circle cx="76" cy="66" r="3"/><circle cx="128" cy="40" r="18"/><path d="M120 40l6 6 11-12"/>'
const ART_CHAIN =
  '<rect x="34" y="44" width="58" height="32" rx="16" transform="rotate(-20 63 60)"/><rect x="78" y="44" width="58" height="32" rx="16" transform="rotate(-20 107 60)"/><path d="M14 96h26M8 106h20M140 22h16M146 12h12"/>'

interface Step {
  title: string
  text: string
  art: string
}

function steps(ctx: PageContext): Step[] {
  const { invitesEnabled, emailsEnabled } = ctx.values
  const { SITE_NAME, INVITE_EXPIRY_DAYS, PENDING_REQUEST_DAYS } = ctx.html
  const signIn: Step = {
    title: 'Sign in with Google',
    text: "Use your Google account. There's no password to create.",
    art: ART_KEY,
  }
  const first: Step = {
    title: 'Share your first link',
    text: `Paste a long address, get a short ${SITE_NAME} link, and watch the clicks come in.`,
    art: ART_CHAIN,
  }
  if (!invitesEnabled) return [signIn, first]
  return [
    signIn,
    {
      title: 'Accept an invite, or ask',
      text: `Invited by a member? Sign in with the invited Google address within ${INVITE_EXPIRY_DAYS} and you're in. Not yet? Write a line about why you'd like to join. Requests stay open for ${PENDING_REQUEST_DAYS} while the admin decides.`,
      art: ART_ENVELOPE,
    },
    {
      title: "You're in",
      text: emailsEnabled
        ? 'When the admin approves you, you get an email and can start.'
        : "Sign in again once you're approved.",
      art: ART_DOOR,
    },
    first,
  ]
}

function row(step: Step, index: number): string {
  const number = String(index + 1).padStart(2, '0')
  return `<li>
            <span class="st-n" aria-hidden="true">${number}</span>
            <div class="st-text"><h3>${step.title}</h3><p>${step.text}</p></div>
            <svg class="st-art" viewBox="0 0 160 120" aria-hidden="true">${step.art}</svg>
          </li>`
}

export function renderJoin(ctx: PageContext): string {
  const intro = ctx.values.invitesEnabled
    ? 'No passwords, no long forms. Four steps from signing in to sharing your first link.'
    : JOINING_CLOSED
  return `<section id="how" class="scroll-mt-20 border-y border-base-300 bg-base-200 py-20">
      <div class="mx-auto grid max-w-6xl gap-12 px-4 lg:grid-cols-[1fr_1.6fr]">
        <div class="lg:sticky lg:top-28 lg:self-start">
          <p class="text-sm font-semibold uppercase tracking-widest text-base-content/50">How to join</p>
          <h2 class="mt-2 text-4xl font-bold tracking-tight text-balance">From hello to your first link.</h2>
          <p class="mt-4 text-base-content/70">${intro}</p>
          <a href="${ctx.html.APP_URL}" class="btn btn-primary mt-6">Start with step 1</a>
        </div>
        <ol class="steps-type">
          ${steps(ctx).map(row).join('\n          ')}
        </ol>
      </div>
    </section>`
}
