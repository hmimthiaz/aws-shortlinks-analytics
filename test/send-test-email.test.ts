import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { MailMessage } from '../src/shared/mailer.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { FAKE_INVITE_TOKEN, recipient, sendTestEmails } from '../scripts/send-test-email.js'

const config = loadConfig('test/fixtures/deploy.json')
const settings = { ...settingsFromConfig(config, { app: 'app.example.com' }), emailsEnabled: true }

describe('sendTestEmails', () => {
  it('sends the invite and the welcome to the address, with a link that accepts nothing', async () => {
    const sent: MailMessage[] = []
    await sendTestEmails(
      'me@example.org',
      settings,
      { send: (m) => Promise.resolve(void sent.push(m)) },
      0,
    )
    expect(sent.map((m) => m.to)).toEqual(['me@example.org', 'me@example.org'])
    const link = `https://app.example.com/#/invite/${FAKE_INVITE_TOKEN}`
    expect(FAKE_INVITE_TOKEN).toHaveLength(43)
    expect(sent[0]?.text).toContain(link)
    expect(sent[0]?.html).toContain(`href="${link}"`)
    expect(sent[1]?.subject).toContain("You're in")
  })

  it('refuses when emails are off', async () => {
    const sent: MailMessage[] = []
    await expect(
      sendTestEmails(
        'me@example.org',
        { ...settings, emailsEnabled: false },
        { send: (m) => Promise.resolve(void sent.push(m)) },
        0,
      ),
    ).rejects.toThrow('emailsEnabled is false')
    expect(sent).toEqual([])
  })
})

describe('recipient', () => {
  it('defaults to the SES simulator and accepts one address', () => {
    expect(recipient([])).toBe('success@simulator.amazonses.com')
    expect(recipient(['me@example.org'])).toBe('me@example.org')
  })

  it('rejects a bad address and extra arguments', () => {
    expect(() => recipient(['not-an-address'])).toThrow('not-an-address is not an email address')
    expect(() => recipient(['a@example.org', 'b@example.org'])).toThrow('Usage:')
  })
})
