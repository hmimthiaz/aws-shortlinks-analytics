import { renderBlocks } from './blocks.js'
import { escapeHtml } from './html.js'
import { formatInline } from './inline.js'
import type { PageContext } from './sections.js'

export function renderContactRef(ctx: PageContext): string {
  if (ctx.values.contactForm) return '<a class="link" href="/contact">the contact form</a>'
  return '<a class="link" href="mailto:{{CONTACT_EMAIL}}">{{CONTACT_EMAIL}}</a>'
}

export function renderOperatorName(ctx: PageContext): string {
  const url = ctx.values.site.content.operator?.url
  if (!url) return '{{OPERATOR_NAME}}'
  return `<a class="link" href="${escapeHtml(url)}">{{OPERATOR_NAME}}</a>`
}

export function renderTermsIndependenceExtra(ctx: PageContext): string {
  const extra = ctx.values.site.content.legal?.terms?.independenceExtra
  return extra ? `<p>${formatInline(extra, ctx.link)}</p>` : ''
}

export function renderTermsExtra(ctx: PageContext): string {
  const blocks = ctx.values.site.content.legal?.terms?.extraBlocks
  if (!blocks) return ''
  return renderBlocks(blocks, { ...ctx.link, images: ctx.values.site.images })
}

export function renderPrivacyExtra(ctx: PageContext): string {
  const blocks = ctx.values.site.content.legal?.privacy?.extraBlocks
  if (!blocks) return ''
  return renderBlocks(blocks, { ...ctx.link, images: ctx.values.site.images })
}

export function renderPrivacyRetention(ctx: PageContext): string {
  const contact = ctx.values.contactForm
    ? ', contact messages {{CONTACT_MESSAGE_DAYS}} in the inbox'
    : ''
  return `Raw click logs 13 months${contact}, backups 35 days.`
}

export function renderPrivacyContact(ctx: PageContext): string {
  if (!ctx.values.contactForm) return ''
  const email = ctx.values.emailsEnabled
    ? ' A copy of each message is emailed to the operator so they can reply from their own mailbox.'
    : ''
  return `<h2 id="when-you-contact-us">When you contact us</h2>
          <p>
            For a message sent with the contact form we keep the topic, your name, your email
            address, your message and, for a harmful-link report, the short link. Messages stay in
            the admin inbox for {{CONTACT_MESSAGE_DAYS}}; backups may hold them for up to 35 days
            after that. We keep no IP address or browser details with them; the reCAPTCHA score is
            stored as a number.${email}
          </p>
          <p>
            The contact page uses Google reCAPTCHA Enterprise to stop spam. On that page only, it
            sends your IP address and browser data to Google, under
            <a class="link" href="https://policies.google.com/privacy">Google's Privacy Policy</a>.
          </p>`
}

const PRIVACY_HEADINGS: readonly (readonly [string, string])[] = [
  ['who-is-responsible', 'Who is responsible'],
  ['people-who-sign-in', 'People who sign in'],
  ['members', 'Members'],
  ['invites', 'Invites'],
  ['requests-to-join', 'Requests to join'],
  ['link-checks', 'Link checks'],
  ['deleted-links-and-accounts', 'Deleted links and accounts'],
  ['blocked-accounts', 'Blocked accounts'],
  ['visitors', 'Visitors'],
  ['google-analytics', 'Google Analytics'],
  ['when-you-contact-us', 'When you contact us'],
  ['where-data-is-kept', 'Where data is kept'],
  ['your-choices', 'Your choices'],
  ['changes', 'Changes'],
]

export function renderPrivacyToc(ctx: PageContext): string {
  return PRIVACY_HEADINGS.filter(([id]) => {
    if (id === 'google-analytics') return Boolean(ctx.values.googleAnalyticsId)
    if (id === 'when-you-contact-us') return Boolean(ctx.values.contactForm)
    return true
  })
    .map(([id, title]) => `<li><a href="#${id}">${title}</a></li>`)
    .join('')
}
