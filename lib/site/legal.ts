import type { Block } from '../../config/site-schema.js'
import { renderBlocks } from './blocks.js'
import { escapeHtml } from './html.js'
import { formatInline } from './inline.js'
import type { PageContext } from './sections.js'

export function renderContactRef(ctx: PageContext): string {
  if (ctx.values.contactForm) return '<a class="link" href="/contact">the contact form</a>'
  const email = ctx.html.CONTACT_EMAIL
  return `<a class="link" href="mailto:${email}">${email}</a>`
}

export function renderOperatorName(ctx: PageContext): string {
  const url = ctx.values.site.content.operator?.url
  const name = ctx.html.OPERATOR_NAME
  if (!url) return name
  return `<a class="link" href="${escapeHtml(url)}">${name}</a>`
}

export function renderTermsIndependenceExtra(ctx: PageContext): string {
  const extra = ctx.values.site.content.legal?.terms?.independenceExtra
  return extra ? `<p>${formatInline(extra)}</p>` : ''
}

function renderExtraBlocks(
  ctx: PageContext,
  blocks: Block[] | undefined,
  headingIds: boolean,
): string {
  if (!blocks) return ''
  return renderBlocks(blocks, { images: ctx.values.site.images, headingIds })
}

export function renderTermsExtra(ctx: PageContext): string {
  return renderExtraBlocks(ctx, ctx.values.site.content.legal?.terms?.extraBlocks, false)
}

export function renderPrivacyExtra(ctx: PageContext): string {
  return renderExtraBlocks(ctx, ctx.values.site.content.legal?.privacy?.extraBlocks, true)
}

export function renderPrivacyRetention(ctx: PageContext): string {
  const contact = ctx.values.contactForm
    ? `, contact messages ${ctx.html.CONTACT_MESSAGE_DAYS} in the inbox`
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
            the admin inbox for ${ctx.html.CONTACT_MESSAGE_DAYS}; backups may hold them for up to 35 days
            after that. We keep no IP address or browser details with them; the reCAPTCHA score is
            stored as a number.${email}
          </p>
          <p>
            The contact page uses Google reCAPTCHA Enterprise to stop spam. On that page only, it
            sends your IP address and browser data to Google, under
            <a class="link" href="https://policies.google.com/privacy">Google's Privacy Policy</a>.
          </p>`
}
