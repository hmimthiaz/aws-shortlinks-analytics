import type { MailMessage } from '../shared/mailer.js'
import type { RuntimeSettings } from '../shared/settings.js'
import { days } from '../shared/time.js'
import { personEmail } from './html-email.js'
import { plainName } from './plain-name.js'

export function inviteMessage(
  i: {
    to: string
    inviterEmail: string
    inviterName?: string
    inviterSub?: string
    byAdmin: boolean
    link: string
  },
  s: RuntimeSettings,
  now: number,
): MailMessage {
  const name = plainName(i.inviterName)
  const inviter = name ?? i.inviterEmail
  const heading = `${inviter} invited you to ${s.domain}`
  const who = name === undefined ? i.inviterEmail : `${name} (${i.inviterEmail})`
  const mail = personEmail(
    {
      preheader: `Sign in with Google to join ${s.domain}.`,
      heading,
      paragraphs: [
        [
          `${s.domain} is a members-only link shortener. Links are checked for safety and counted without storing anyone's IP address. ${who} thought you'd like it.`,
        ],
        [
          'To join, sign in with Google using the account ',
          { strong: i.to },
          `. The invite only works with that Google account, and it expires in ${days(s.limits.inviteExpiryDays)}.`,
        ],
      ],
      button: { label: 'Accept the invite', href: i.link },
      why: `You got it because ${who}, ${i.byAdmin ? 'the admin' : 'a member'}, invited ${i.to}.`,
    },
    s,
    now,
  )
  return {
    to: i.to,
    subject: heading,
    ...mail,
    tags:
      i.inviterSub === undefined ? { kind: 'invite' } : { kind: 'invite', inviter: i.inviterSub },
  }
}

export function welcomeMessage(i: { to: string }, s: RuntimeSettings, now: number): MailMessage {
  const heading = `You're in. Welcome to ${s.domain}`
  const mail = personEmail(
    {
      preheader: 'Your request was approved. Make your first short link.',
      heading,
      paragraphs: [
        [
          'Your request to join was approved. Sign in with the Google account ',
          { strong: i.to },
          ' and make your first short link.',
        ],
      ],
      button: { label: `Open ${s.domain}`, href: `${s.appOrigin}/` },
      why: `You got it because ${i.to} asked to join ${s.domain}.`,
    },
    s,
    now,
  )
  return {
    to: i.to,
    subject: `You're in: welcome to ${s.domain}`,
    ...mail,
    tags: { kind: 'welcome' },
  }
}

export function contactNotice(
  m: { topicLabel: string; name: string; email: string; message: string; shortLink?: string },
  s: RuntimeSettings,
): MailMessage {
  return {
    to: s.contactEmail,
    subject: `New message: ${m.topicLabel}`,
    replyTo: m.email,
    text: [
      `From: ${m.name} <${m.email}>`,
      `Topic: ${m.topicLabel}`,
      ...(m.shortLink === undefined ? [] : [`Short link: ${m.shortLink}`]),
      '',
      m.message,
      '',
      `Reply to this email to answer. Read it in the inbox: ${s.appOrigin}/#/admin/messages`,
    ].join('\n'),
    tags: { kind: 'contact' },
  }
}

export function digestAlert(
  pending: number,
  s: RuntimeSettings,
): { subject: string; text: string } {
  return {
    subject: `${pending} request${pending === 1 ? '' : 's'} to join waiting`,
    text: `Review them at ${s.appOrigin}/`,
  }
}

export function invitesOffAlert(i: { memberEmail?: string; bounced: string }): {
  subject: string
  text: string
} {
  if (i.memberEmail === undefined) {
    return { subject: 'Admin invite bounced', text: `An invite to ${i.bounced} bounced.` }
  }
  return {
    subject: `Invites switched off for ${i.memberEmail}`,
    text: `An invite they sent to ${i.bounced} bounced, so their invites are off. Turn them back on in the app.`,
  }
}
