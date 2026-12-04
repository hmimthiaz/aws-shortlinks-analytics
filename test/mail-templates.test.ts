import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import {
  contactNotice,
  digestAlert,
  inviteMessage,
  invitesOffAlert,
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
    expect(message.html).toContain('<b>b@gmail.com</b>')
    expect(message.html).toContain(
      'opacity:0;color:transparent;">example.com is a members-only link shortener.</div>',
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
    expect(message.html).toContain('<b>b@gmail.com</b>')
    expect(message.html).toContain(
      'opacity:0;color:transparent;">Your request to join was approved.</div>',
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
      'From: Sam <sam@example.org>\nTopic: Harmful link\nShort link: https://example.com/abc\n\nHello\n\nReply to this email to answer. Read it in the inbox: https://app.example.com/#/admin/messages',
    )
  })

  it('omits the short link line when not given', () => {
    expect(contactNotice(m, settings(3)).text).not.toContain('Short link')
  })
})

describe('alerts', () => {
  it('pluralises the digest subject', () => {
    expect(digestAlert(1, settings(3)).subject).toBe('1 request to join waiting')
    expect(digestAlert(3, settings(3)).subject).toBe('3 requests to join waiting')
    expect(digestAlert(3, settings(3)).text).toBe('Review them at https://app.example.com/')
  })

  it('builds the invites-off alerts', () => {
    expect(invitesOffAlert({ memberEmail: 'm@example.org', bounced: 'x@example.org' })).toEqual({
      subject: 'Invites switched off for m@example.org',
      text: 'An invite they sent to x@example.org bounced, so their invites are off. Turn them back on in the app.',
    })
    expect(invitesOffAlert({ bounced: 'x@example.org' })).toEqual({
      subject: 'Admin invite bounced',
      text: 'An invite to x@example.org bounced.',
    })
  })
})
