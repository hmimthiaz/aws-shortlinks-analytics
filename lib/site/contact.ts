import {
  CONTACT_ERRORS,
  CONTACT_LIMITS,
  CONTACT_TOPIC_LABELS,
  CONTACT_TOPICS,
  type ContactTopic,
  TOPICS_WITH_SHORT_LINK,
} from '../../src/shared/contact.js'
import { escapeHtml } from './html.js'
import { lucideIcon } from './icons.js'
import type { PageContext } from './sections.js'

const PILL = 'inline-block rounded-full border border-base-300 px-3.5 py-1.5 text-sm'
const LABEL = 'mb-1.5 block text-sm font-semibold'

const error = (name: string): string =>
  `<p class="field-error mt-1 text-xs" id="${name}-error" data-error-for="${name}"></p>`

function topic(value: ContactTopic): string {
  const checked = value === 'question' ? ' checked' : ''
  return `<label class="topic cursor-pointer"><input type="radio" name="topic" value="${value}"${checked} /><span class="${PILL}">${CONTACT_TOPIC_LABELS[value]}</span></label>`
}

function renderForm(ctx: PageContext, siteKey: string): string {
  const { domain, appHost, invitesEnabled } = ctx.values
  const { nameMax, emailMax, messageMin, messageMax } = CONTACT_LIMITS
  const topics = CONTACT_TOPICS.filter((value) => value !== 'invite' || invitesEnabled)
    .map(topic)
    .join('\n')
  const attrs = [
    `data-endpoint="${escapeHtml(`https://${appHost}/api/contact`)}"`,
    `data-site-key="${escapeHtml(siteKey)}"`,
    `data-domain="${escapeHtml(domain)}"`,
    `data-link-topics="${[...TOPICS_WITH_SHORT_LINK].join(' ')}"`,
    `data-name-max="${nameMax}"`,
    `data-email-max="${emailMax}"`,
    `data-message-min="${messageMin}"`,
    `data-message-max="${messageMax}"`,
    `data-error-topic="${escapeHtml(CONTACT_ERRORS.topic)}"`,
    `data-error-name="${escapeHtml(CONTACT_ERRORS.name)}"`,
    `data-error-email="${escapeHtml(CONTACT_ERRORS.email)}"`,
    `data-error-message="${escapeHtml(CONTACT_ERRORS.message)}"`,
  ].join(' ')
  return `<div class="form-wrap card-flat p-6 sm:p-8">
<form id="contact-form" class="space-y-5" method="post" novalidate ${attrs}>
<fieldset>
<legend class="mb-2 text-sm font-semibold">Topic</legend>
<div class="flex flex-wrap gap-2">
${topics}
</div>
<div class="shortlink-field mt-5">
<label class="${LABEL}" for="shortLink">Short link</label>
<input id="shortLink" name="shortLink" class="input w-full" placeholder="${escapeHtml(domain)}/k7f2qax" aria-describedby="shortLink-error" />
${error('shortLink')}
</div>
</fieldset>
<div class="grid gap-5 sm:grid-cols-2">
<div>
<label class="${LABEL}" for="name">Name</label>
<input id="name" name="name" class="input w-full" maxlength="${nameMax}" autocomplete="name" aria-describedby="name-error" />
${error('name')}
</div>
<div>
<label class="${LABEL}" for="email">Email</label>
<input id="email" name="email" type="email" class="input w-full" maxlength="${emailMax}" autocomplete="email" aria-describedby="email-error" />
${error('email')}
</div>
</div>
<div>
<div class="mb-1.5 flex justify-between text-sm"><label class="font-semibold" for="message">Message</label><span class="text-base-content/50" data-counter>0 / ${messageMax.toLocaleString('en-US')}</span></div>
<textarea id="message" name="message" class="textarea h-36 w-full" maxlength="${messageMax}" placeholder="How can we help?" aria-describedby="message-error"></textarea>
${error('message')}
</div>
<div class="sr-only" aria-hidden="true"><input type="text" name="hp_note" tabindex="-1" autocomplete="off" aria-hidden="true" /></div>
<div class="space-y-4">
<p class="text-sm text-base-content/60">This site is protected by reCAPTCHA and the Google <a class="link" href="https://policies.google.com/privacy">Privacy Policy</a> and <a class="link" href="https://policies.google.com/terms">Terms of Service</a> apply.</p>
<p class="text-sm text-base-content/60">Messages are kept for ${ctx.html.CONTACT_MESSAGE_DAYS} in our inbox.</p>
<div data-form-error role="alert" class="hidden text-sm text-error"></div>
<button type="submit" class="btn btn-primary px-6" disabled>${lucideIcon('send', 'size-4')}Send message</button>
<noscript><p class="text-sm text-base-content/60">Sending a message needs JavaScript.</p></noscript>
</div>
</form>
</div>
<div class="sent card-flat flex-col items-center p-10 text-center" role="status" tabindex="-1">
<span class="icon-tile !size-14 !rounded-2xl">${lucideIcon('check', 'size-7')}</span>
<h2 class="mt-5 text-2xl font-bold tracking-tight">Message sent.</h2>
<p class="mt-2 max-w-sm text-base-content/70">Thanks. We'll reply to the email you gave, usually within a few days.</p>
<a href="/" class="btn btn-ghost mt-6">Back to ${ctx.html.SITE_NAME}</a>
</div>
<script src="/site/assets/contact.js" defer></script>`
}

export function renderContactForm(ctx: PageContext): string {
  const form = ctx.values.contactForm
  if (form) return renderForm(ctx, form.siteKey)
  const email = ctx.html.CONTACT_EMAIL
  return `<div class="card-flat p-6 sm:p-8"><p>Email us at <a class="link" href="mailto:${email}">${email}</a>.</p></div>`
}
