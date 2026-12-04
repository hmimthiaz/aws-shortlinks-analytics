import { escapeHtml } from '../shared/escape-html.js'
import type { InlineImage } from '../shared/mailer.js'
import { contactFormPublished, type RuntimeSettings } from '../shared/settings.js'
import { localDate } from '../shared/time.js'
import { BRAND_ICON } from './brand-icon.js'

type Paragraph = (string | { strong: string })[]

export interface PersonEmail {
  preheader: string
  heading: string
  paragraphs: Paragraph[]
  button: { label: string; href: string }
  why: string
}

const FONT = "Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

const BODY = '#404040'

function paragraphHtml(p: Paragraph, quiet: Quiet): string {
  const inner = p
    .map((part) =>
      typeof part === 'string' ? quiet(part, BODY) : `<b>${quiet(part.strong, BODY)}</b>`,
    )
    .join('')
  return `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${BODY};">${inner}</p>`
}

type Quiet = (text: string, color: string) => string

/**
 * Escapes text and links each email address and the site's domain ourselves, in the text's own
 * colour, so mail apps don't turn them into blue underlined links of their own.
 */
function quietLinks(domain: string): Quiet {
  const email = String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+`
  const literal = domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const site = String.raw`(?<![\w.@/-])${literal}(?![\w-]|\.\w)`
  const pattern = new RegExp(`(${email})|(${site})`, 'g')
  return (text, color) =>
    escapeHtml(text).replace(pattern, (match: string, address?: string) => {
      const href = address === undefined ? `https://${match}` : `mailto:${match}`
      return `<a href="${href}" style="color:${color};text-decoration:none;">${match}</a>`
    })
}

function paragraphText(p: Paragraph): string {
  return p.map((part) => (typeof part === 'string' ? part : part.strong)).join('')
}

function wordmark(domain: string): { label: string; tail: string } {
  const dot = domain.lastIndexOf('.')
  const label = dot === -1 ? domain : domain.slice(0, dot)
  return { label, tail: domain.slice(label.length) }
}

const PREHEADER_FILLER = '&#847;&zwnj;&nbsp;'.repeat(40)

export function personEmail(
  e: PersonEmail,
  s: RuntimeSettings,
  now: number,
): { html: string; text: string; images: InlineImage[] } {
  const site = `https://${s.domain}`
  const contact = contactFormPublished(s) ? `${site}/contact` : `mailto:${s.contactEmail}`
  const privacy = `${site}/privacy`
  const terms = `${site}/terms`
  const year = localDate(now, s.timeZone).slice(0, 4)
  const { label, tail } = wordmark(s.domain)
  const quiet = quietLinks(s.domain)
  const muted = '#737373'
  const href = escapeHtml(e.button.href)
  const link = (url: string, name: string): string =>
    `<a href="${escapeHtml(url)}" style="color:${muted};">${name}</a>`

  const sentBy = `This email was sent by ${s.domain}, a members-only link shortener at ${site}, from an address that doesn't receive replies.`
  const never = `${s.domain} will never ask for your password. If you weren't expecting this email, you can ignore it: nothing happens unless you use the link.`

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no"><style>a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important;font-size:inherit!important;font-family:inherit!important;font-weight:inherit!important;line-height:inherit!important;}</style><title>${escapeHtml(e.heading)}</title></head>
<body style="margin:0;padding:0;background:#fafafa;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(e.preheader)}${PREHEADER_FILLER}</div>
<div style="background:#fafafa;padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;font-family:${FONT};">
<tr><td style="padding:0 4px 16px;"><table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="vertical-align:middle;padding-right:10px;"><img src="cid:${BRAND_ICON.contentId}" width="32" height="32" alt="" style="display:block;width:32px;height:32px;border:0;border-radius:8px;"></td>
<td style="vertical-align:middle;font-size:20px;font-weight:700;letter-spacing:-0.02em;color:#0a0a0a;"><a href="${escapeHtml(site)}" style="color:#0a0a0a;text-decoration:none;">${escapeHtml(label)}<span style="color:#8a8a8a;">${escapeHtml(tail)}</span></a></td></tr></table></td></tr>
<tr><td style="background:#fff;border:1px solid #e5e5e5;border-radius:14px;padding:32px;">
<div style="height:3px;width:48px;border-radius:3px;background:#ec4899;background-image:linear-gradient(90deg,#f97316,#ec4899,#8b5cf6);margin:0 0 20px;"></div>
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.25;font-weight:800;color:#0a0a0a;">${quiet(e.heading, '#0a0a0a')}</h1>${e.paragraphs.map((p) => paragraphHtml(p, quiet)).join('')}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 20px;"><tr><td style="background:#0a0a0a;border-radius:999px;">
<a href="${href}" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;color:#fff;text-decoration:none;">${escapeHtml(e.button.label)}</a></td></tr></table>
<p style="margin:0;font-size:12px;line-height:1.5;color:#737373;">Or paste this link into your browser:<br><a href="${href}" style="color:#737373;word-break:break-all;">${href}</a></p></td></tr>
<tr><td style="padding:20px 4px 0;font-size:12px;line-height:1.6;color:#737373;">
<p style="margin:0 0 8px;">This email was sent by <b style="color:#525252;">${quiet(s.domain, '#525252')}</b>, a members-only link shortener at ${link(site, escapeHtml(site))}, from an address that doesn't receive replies.</p>
<p style="margin:0 0 8px;">${quiet(e.why, muted)}</p>
<p style="margin:0 0 8px;">${quiet(never, muted)}</p>
<p style="margin:0;">© ${year} ${quiet(s.domain, muted)} · ${link(contact, 'Contact')} · ${link(privacy, 'Privacy')} · ${link(terms, 'Terms')}</p></td></tr></table></div>
</body></html>
`

  const text = [
    e.heading,
    '',
    ...e.paragraphs.flatMap((p) => [paragraphText(p), '']),
    `${e.button.label}: ${e.button.href}`,
    '',
    '—',
    sentBy,
    e.why,
    never,
    `Contact: ${contact} · Privacy: ${privacy} · Terms: ${terms}`,
  ].join('\n')

  return { html, text, images: [BRAND_ICON] }
}
