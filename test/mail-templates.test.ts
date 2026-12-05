import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import {
  checkLimitAlert,
  contactNotice,
  digestAlert,
  inviteMessage,
  invitesOffAlert,
  linkDisabledAlert,
  mcpCapAlert,
  welcomeMessage,
} from '../src/mail/templates.js'
import { settingsFromConfig, type RuntimeSettings } from '../src/shared/settings.js'

const config = loadConfig('test/fixtures/deploy.json')
const base = settingsFromConfig(config, { app: 'app.example.com' })
const settings = (inviteExpiryDays: number): RuntimeSettings => ({
  ...base,
  domain: 'example.com',
  appOrigin: 'https://app.example.com',
  limits: { ...base.limits, inviteExpiryDays },
})

const NOW = Date.UTC(2026, 11, 4)

const invite = {
  to: 'b@gmail.com',
  inviterEmail: 'friend@example.org',
  inviterName: 'Omar Hassan',
  inviterSub: '42',
  byAdmin: false,
  link: 'https://app.example.com/invite#t',
}

describe('inviteMessage', () => {
  it('builds the subject, text, html, icon and tags', () => {
    const message = inviteMessage(invite, settings(3), NOW)
    expect(message.subject).toBe('Omar Hassan invited you to example.com')
    expect(message.text).toContain('Omar Hassan invited you to example.com')
    expect(message.text).toContain("Omar Hassan (friend@example.org) thought you'd like it.")
    expect(message.text).toContain(
      'To join, sign in with Google using the account b@gmail.com. The invite only works with that Google account, and it expires in 3 days.',
    )
    expect(message.text).toContain('Accept the invite: https://app.example.com/invite#t')
    expect(message.text).toContain(
      'You got it because Omar Hassan (friend@example.org), a member, invited b@gmail.com.',
    )
    expect(message.html).toContain(
      '<b><a href="mailto:b@gmail.com" style="color:#404040;text-decoration:none;">b@gmail.com</a></b>',
    )
    expect(message.html).toContain(
      'opacity:0;color:transparent;">example.com is a members-only link shortener.&#847;&zwnj;&nbsp;',
    )
    expect(message.images?.map((image) => image.contentId)).toEqual(['brand-icon'])
    expect(message.tags).toEqual({ kind: 'invite', inviter: '42' })
  })

  it('says the admin invited when the admin sent it', () => {
    const message = inviteMessage({ ...invite, byAdmin: true }, settings(3), NOW)
    expect(message.text).toContain(
      'You got it because Omar Hassan (friend@example.org), the admin, invited b@gmail.com.',
    )
  })

  it.each([undefined, 'Win at evil.com'])('falls back to the address for the name %s', (name) => {
    const message = inviteMessage({ ...invite, inviterName: name }, settings(3), NOW)
    expect(message.subject).toBe('friend@example.org invited you to example.com')
    expect(message.text).toContain("friend@example.org thought you'd like it.")
    expect(message.text).not.toContain('(friend@example.org)')
    expect(message.text).toContain(
      'You got it because friend@example.org, a member, invited b@gmail.com.',
    )
    expect(message.html).not.toContain('evil.com')
  })

  it('uses the singular for one day', () => {
    expect(inviteMessage(invite, settings(1), NOW).text).toContain('expires in 1 day.')
  })

  it('omits the inviter tag without inviterSub', () => {
    expect(inviteMessage({ ...invite, inviterSub: undefined }, settings(3), NOW).tags).toEqual({
      kind: 'invite',
    })
  })
})

describe('welcomeMessage', () => {
  it('builds the message', () => {
    const message = welcomeMessage({ to: 'b@gmail.com' }, settings(3), NOW)
    expect(message.subject).toBe("You're in: welcome to example.com")
    expect(message.text).toContain("You're in. Welcome to example.com")
    expect(message.text).toContain(
      'Your request to join was approved. Sign in with the Google account b@gmail.com and make your first short link.',
    )
    expect(message.text).toContain('Open example.com: https://app.example.com/')
    expect(message.text).toContain('You got it because b@gmail.com asked to join example.com.')
    expect(message.html).toContain(
      '<b><a href="mailto:b@gmail.com" style="color:#404040;text-decoration:none;">b@gmail.com</a></b>',
    )
    expect(message.html).toContain(
      'opacity:0;color:transparent;">Your request to join was approved.&#847;&zwnj;&nbsp;',
    )
    expect(message.images?.map((image) => image.contentId)).toEqual(['brand-icon'])
    expect(message.tags).toEqual({ kind: 'welcome' })
  })
})

describe('contactNotice', () => {
  const m = { topicLabel: 'Harmful link', name: 'Sam', email: 'sam@example.org', message: 'Hello' }

  it('builds the notice', () => {
    const s = { ...settings(3), contactEmail: 'owner@example.com' }
    const message = contactNotice({ ...m, shortLink: 'https://example.com/abc' }, s)
    expect(message.to).toBe('owner@example.com')
    expect(message.subject).toBe('New message: Harmful link')
    expect(message.replyTo).toBe('sam@example.org')
    expect(message.tags).toEqual({ kind: 'contact' })
    expect(message.text).toBe(
      'From: Sam <sam@example.org>\nTopic: Harmful link\nShort link: https://example.com/abc\n\nHello\n\nReply to this email to answer Sam directly.\nRead it in the inbox: https://app.example.com/#/admin/messages\nSent from the contact form on example.com.',
    )
  })

  it('omits the short link line when not given', () => {
    expect(contactNotice(m, settings(3)).text).not.toContain('Short link')
  })
})

describe('alerts', () => {
  it('pluralises the digest', () => {
    expect(digestAlert(1, settings(3))).toEqual({
      subject: '1 request to join is waiting',
      text: '1 person asked to join example.com and is waiting for your review.\n\nReview them: https://app.example.com/#/admin/requests',
    })
    expect(digestAlert(3, settings(3))).toEqual({
      subject: '3 requests to join are waiting',
      text: '3 people asked to join example.com and are waiting for your review.\n\nReview them: https://app.example.com/#/admin/requests',
    })
  })

  it('builds the invites-off alerts', () => {
    expect(
      invitesOffAlert({ memberEmail: 'm@example.org', bounced: 'x@example.org' }, settings(3)),
    ).toEqual({
      subject: 'Invites switched off for m@example.org',
      text: "An invite from m@example.org to x@example.org couldn't be delivered, so their invites are now off.\n\nCheck with them, then turn invites back on from their member page: https://app.example.com/#/admin/members",
    })
    expect(invitesOffAlert({ bounced: 'x@example.org' }, settings(3))).toEqual({
      subject: 'Your invite to x@example.org bounced',
      text: "Your invite to x@example.org couldn't be delivered.\n\nCheck the address and send a new invite: https://app.example.com/#/invites",
    })
  })

  it('keeps the invites-off subjects within the mailer limit for a very long address', () => {
    const long = `${'a'.repeat(240)}@example.org`
    const prefix = '[example.com] '.length
    const bounced = invitesOffAlert({ bounced: long }, settings(3))
    expect(bounced.subject.length + prefix).toBeLessThanOrEqual(200)
    expect(bounced.text).toContain(long)
    const member = invitesOffAlert({ memberEmail: long, bounced: 'x@example.org' }, settings(3))
    expect(member.subject.length + prefix).toBeLessThanOrEqual(200)
    expect(member.subject).toContain('…')
    expect(member.text).toContain(long)
  })

  it('builds the link-disabled alert', () => {
    expect(linkDisabledAlert({ code: 'abc', notice: 'Unsafe.' }, settings(3))).toEqual({
      subject: 'example.com/abc was disabled by the re-check',
      text: 'The scheduled safety re-check disabled example.com/abc.\n\nReason: Unsafe.\n\nSee all links: https://app.example.com/#/admin/links',
    })
  })

  it('builds the three check-limit alerts', () => {
    const base = { date: '2026-12-04', timeZone: 'Asia/Dubai' }
    expect(checkLimitAlert({ ...base, which: 'site', limit: 2000 })).toEqual({
      subject: 'Link checks paused: daily limit reached',
      text: "Members used today's 2000 Web Risk calls on 4 December 2026 (the daily limit minus the re-check's share). New and edited links are refused until midnight (Asia/Dubai).",
    })
    expect(checkLimitAlert({ ...base, which: 're-check', limit: 1000 })).toEqual({
      subject: 'Re-check paused: daily share used',
      text: 'The re-check used its share of 1000 Web Risk calls on 4 December 2026. It stops for today and continues after midnight (Asia/Dubai).',
    })
    expect(checkLimitAlert({ ...base, which: 'member', limit: 150 })).toEqual({
      subject: 'A member reached their daily link-check limit',
      text: 'A member used their 150 Web Risk calls for 4 December 2026. Their new and edited links are refused until midnight (Asia/Dubai).',
    })
  })
})

describe('mcpCapAlert', () => {
  const base = { limit: 50000, date: '2026-12-05', timeZone: 'Asia/Dubai' }

  it('names each paused MCP cap', () => {
    expect(mcpCapAlert({ ...base, which: 'CALLS' }).subject).toBe(
      'MCP calls paused: daily limit reached',
    )
    expect(mcpCapAlert({ ...base, which: 'AUTHORIZE' }).subject).toBe(
      'MCP sign-ins paused: daily limit reached',
    )
    expect(mcpCapAlert({ ...base, which: 'REGISTER' }).subject).toBe(
      'MCP app registrations paused: daily limit reached',
    )
    expect(mcpCapAlert({ ...base, which: 'TOKEN' }).subject).toBe(
      'MCP token requests paused: daily limit reached',
    )
  })

  it('says the limit, the day and when it resumes', () => {
    const { text } = mcpCapAlert({ ...base, which: 'CALLS' })
    expect(text).toContain('50000')
    expect(text).toContain('5 December 2026')
    expect(text).toContain('until midnight (Asia/Dubai)')
  })
})
