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

const invite = {
  to: 'b@gmail.com',
  inviterEmail: 'friend@example.org',
  inviterSub: '42',
  link: 'https://app.example.com/invite#t',
}

describe('inviteMessage', () => {
  it('builds the subject, text and tags', () => {
    const message = inviteMessage(invite, settings(3))
    expect(message.subject).toBe('friend@example.org invited you to example.com')
    expect(message.text).toContain('Accept the invite: https://app.example.com/invite#t')
    expect(message.text).toContain(
      'This invite works only for b@gmail.com, which must be a Google account (Gmail or Google Workspace).',
    )
    expect(message.text).toContain('It expires in 3 days.')
    expect(message.text).toContain("If you don't know friend@example.org, ignore this email.")
    expect(message.tags).toEqual({ kind: 'invite', inviter: '42' })
  })

  it('uses the singular for one day', () => {
    expect(inviteMessage(invite, settings(1)).text).toContain('It expires in 1 day.')
  })

  it('omits the inviter tag without inviterSub', () => {
    const admin = { to: invite.to, inviterEmail: invite.inviterEmail, link: invite.link }
    expect(inviteMessage(admin, settings(3)).tags).toEqual({ kind: 'invite' })
  })
})

describe('welcomeMessage', () => {
  it('builds the message', () => {
    const message = welcomeMessage({ to: 'b@gmail.com' }, settings(3))
    expect(message.subject).toBe("You're in: example.com")
    expect(message.text).toBe(
      'Your request to join example.com was approved.\n\nSign in at https://app.example.com/ with the Google account b@gmail.com.',
    )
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
