import { recheckCadence } from './features.js'
import { formatInline } from './inline.js'
import { JOINING_CLOSED } from './copy.js'
import type { PageContext } from './sections.js'

export interface FaqItem {
  q: string
  html: string
  text: string
}

const TAG = /<[^>]*>/g
const SCREEN_READER_NOTE = /<span class="sr-only">[^<]*<\/span>/g

function stripTags(html: string): string {
  let text = html.replace(SCREEN_READER_NOTE, '')
  let previous
  do {
    previous = text
    text = text.replace(TAG, '')
  } while (text !== previous)
  return text
}

export function plainText(html: string): string {
  return stripTags(html)
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&#123;', '{')
    .replaceAll('&amp;', '&')
}

export function faqItems(ctx: PageContext): FaqItem[] {
  const { invitesEnabled, limits, site } = ctx.values
  const cadence = recheckCadence(limits.recheckIntervalDays)
  const invite = invitesEnabled
    ? "Ask a member to invite you, or sign in with Google and write a line about why you'd like to join. The admin reviews every request."
    : JOINING_CLOSED
  const safe = `Every link is checked before it goes live: redirects are followed and the address is checked with Google Web Risk and a blocklist. Live links are checked again ${cadence} while they're being clicked, and a harmful link is switched off. Spotted one? Report it on the`
  const record =
    "The time, which link, your country, the referring site's domain and your browser's user-agent string. Never your IP address, never the full referring address, and no cookies on redirects."
  const own = (readme: string): string =>
    `Yes, it's open source (MIT). You need an AWS account, a domain in Route 53 and a Google Cloud project for sign-in and link checks; the ${readme} walks through the setup.`
  const builtIn: FaqItem[] = [
    {
      q: 'Is a link safe?',
      html: `${safe} <a class="link" href="/contact">contact page</a>.`,
      text: `${safe} contact page.`,
    },
    { q: 'What do you record when I click?', html: record, text: record },
    { q: 'How do I get an invite?', html: invite, text: invite },
    {
      q: 'Can I run this for my own domain?',
      html: own('<a class="link" href="{{README_URL}}">README</a>'),
      text: own('README'),
    },
  ]
  const extra = (site.content.home?.extraFaq ?? []).map(({ q, a }) => {
    const html = formatInline(a, ctx.link)
    return { q: formatInline(q, ctx.link), html, text: plainText(html) }
  })
  return [...builtIn, ...extra]
}

export function renderFaq(ctx: PageContext): string {
  const items = faqItems(ctx)
    .map(
      (item) => `<details class="collapse collapse-arrow border border-base-300 bg-base-100">
          <summary class="collapse-title font-semibold">${item.q}</summary>
          <div class="collapse-content text-sm text-base-content/70">${item.html}</div>
        </details>`,
    )
    .join('\n        ')
  return `<section id="faq" class="mx-auto max-w-3xl scroll-mt-20 px-4">
      <h2 class="text-center text-3xl font-bold tracking-tight">Questions</h2>
      <div class="mt-8 space-y-2">
        ${items}
      </div>
    </section>`
}
