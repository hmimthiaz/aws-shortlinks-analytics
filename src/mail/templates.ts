import type { MailMessage } from '../shared/mailer.js'
import type { RuntimeSettings } from '../shared/settings.js'

export function days(n: number): string {
  return n === 1 ? '1 day' : `${n} days`
}

export function inviteMessage(
  i: { to: string; inviterEmail: string; inviterSub?: string; link: string },
  s: RuntimeSettings,
): MailMessage {
  return {
    to: i.to,
    subject: `${i.inviterEmail} invited you to ${s.domain}`,
    text: [
      `${i.inviterEmail} invited you to ${s.domain}, a link shortener.`,
      '',
      `Accept the invite: ${i.link}`,
      '',
      `This invite works only for ${i.to}, which must be a Google account (Gmail or Google Workspace).`,
      `It expires in ${days(s.limits.inviteExpiryDays)}.`,
      '',
      `If you don't know ${i.inviterEmail}, ignore this email.`,
    ].join('\n'),
    tags:
      i.inviterSub === undefined ? { kind: 'invite' } : { kind: 'invite', inviter: i.inviterSub },
  }
}

export function welcomeMessage(i: { to: string }, s: RuntimeSettings): MailMessage {
  return {
    to: i.to,
    subject: `You're in: ${s.domain}`,
    text: [
      `Your request to join ${s.domain} was approved.`,
      '',
      `Sign in at ${s.appOrigin}/ with the Google account ${i.to}.`,
    ].join('\n'),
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
