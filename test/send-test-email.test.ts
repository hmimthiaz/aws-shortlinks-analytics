import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { MailMessage } from '../src/shared/mailer.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import { sendTestEmails } from '../scripts/send-test-email.js'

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
    expect(sent[0]?.text).toContain('https://app.example.com/accept/test-only-token')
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
