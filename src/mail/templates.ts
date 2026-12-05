import type { MailMessage } from '../shared/mailer.js'
import type { RuntimeSettings } from '../shared/settings.js'
import { days, longDay } from '../shared/time.js'
import { personEmail } from './html-email.js'
import { plainName } from './plain-name.js'
import { MAX_SUBJECT_LENGTH } from './ses-mailer.js'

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
      preheader: `${s.domain} is a members-only link shortener.`,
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
      preheader: 'Your request to join was approved.',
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
      `Reply to this email to answer ${m.name} directly.`,
      `Read it in the inbox: ${s.appOrigin}/#/admin/messages`,
      `Sent from the contact form on ${s.domain}.`,
    ].join('\n'),
    tags: { kind: 'contact' },
  }
}

export function digestAlert(
  pending: number,
  s: RuntimeSettings,
): { subject: string; text: string } {
  const who = pending === 1 ? '1 person asked to join' : `${pending} people asked to join`
  const verb = pending === 1 ? 'is' : 'are'
  return {
    subject: `${pending} request${pending === 1 ? '' : 's'} to join ${verb} waiting`,
    text: [
      `${who} ${s.domain} and ${verb} waiting for your review.`,
      `Review them: ${s.appOrigin}/#/admin/requests`,
    ].join('\n\n'),
  }
}

function subjectAddress(address: string, s: RuntimeSettings, fixedLength: number): string {
  const room = MAX_SUBJECT_LENGTH - `[${s.domain}] `.length - fixedLength
  return address.length <= room ? address : `${address.slice(0, Math.max(room - 1, 0))}…`
}

export function invitesOffAlert(
  i: { memberEmail?: string; bounced: string },
  s: RuntimeSettings,
): { subject: string; text: string } {
  if (i.memberEmail === undefined) {
    return {
      subject: `Your invite to ${subjectAddress(i.bounced, s, 'Your invite to  bounced'.length)} bounced`,
      text: [
        `Your invite to ${i.bounced} couldn't be delivered.`,
        `Check the address and send a new invite: ${s.appOrigin}/#/invites`,
      ].join('\n\n'),
    }
  }
  return {
    subject: `Invites switched off for ${subjectAddress(i.memberEmail, s, 'Invites switched off for '.length)}`,
    text: [
      `An invite from ${i.memberEmail} to ${i.bounced} couldn't be delivered, so their invites are now off.`,
      `Check with them, then turn invites back on from their member page: ${s.appOrigin}/#/admin/members`,
    ].join('\n\n'),
  }
}

export function linkDisabledAlert(
  i: { code: string; notice: string },
  s: RuntimeSettings,
): { subject: string; text: string } {
  const link = `${s.domain}/${i.code}`
  return {
    subject: `${link} was disabled by the re-check`,
    text: [
      `The scheduled safety re-check disabled ${link}.`,
      `Reason: ${i.notice}`,
      `See all links: ${s.appOrigin}/#/admin/links`,
    ].join('\n\n'),
  }
}

export function checkLimitAlert(i: {
  which: 'site' | 're-check' | 'member'
  limit: number
  date: string
  timeZone: string
}): { subject: string; text: string } {
  const day = longDay(i.date)
  switch (i.which) {
    case 'site':
      return {
        subject: 'Link checks paused: daily limit reached',
        text: `Members used today's ${i.limit} Web Risk calls on ${day} (the daily limit minus the re-check's share). New and edited links are refused until midnight (${i.timeZone}).`,
      }
    case 're-check':
      return {
        subject: 'Re-check paused: daily share used',
        text: `The re-check used its share of ${i.limit} Web Risk calls on ${day}. It stops for today and continues after midnight (${i.timeZone}).`,
      }
    case 'member':
      return {
        subject: 'A member reached their daily link-check limit',
        text: `A member used their ${i.limit} Web Risk calls for ${day}. Their new and edited links are refused until midnight (${i.timeZone}).`,
      }
  }
}

const MCP_CAP_ALERTS = {
  AUTHORIZE: { subject: 'MCP sign-ins paused', what: 'MCP sign-in requests' },
  REGISTER: { subject: 'MCP app registrations paused', what: 'MCP app registrations' },
  TOKEN: { subject: 'MCP token requests paused', what: 'MCP token requests' },
  CALLS: { subject: 'MCP calls paused', what: 'MCP calls' },
} as const

export function mcpCapAlert(i: {
  which: 'AUTHORIZE' | 'REGISTER' | 'TOKEN' | 'CALLS'
  limit: number
  date: string
  timeZone: string
}): { subject: string; text: string } {
  const { subject, what } = MCP_CAP_ALERTS[i.which]
  return {
    subject: `${subject}: daily limit reached`,
    text: `The site reached its daily limit of ${i.limit} ${what} on ${longDay(i.date)}. New ones are refused until midnight (${i.timeZone}).`,
  }
}
