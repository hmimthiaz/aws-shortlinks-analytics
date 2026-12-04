import { afterEach, describe, expect, it, vi } from 'vitest'
import { mailNotify } from '../src/mail/mail-notify.js'
import { MailDisabledError } from '../src/shared/mailer.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('mailNotify', () => {
  it('emails the admin and logs only after the send', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const send = vi.fn(() => {
      expect(log).not.toHaveBeenCalled()
      return Promise.resolve()
    })
    await mailNotify({ send }, 'ops@example.com', 'example.com')('Daily limit', 't')
    expect(send).toHaveBeenCalledWith({
      to: 'ops@example.com',
      subject: '[example.com] Daily limit',
      text: 't\n\n—\nSent by example.com to the admin alert address.',
      tags: { kind: 'alert' },
    })
    expect(log).toHaveBeenCalledExactlyOnceWith('Notify sent')
  })

  it('logs a skip, not a send, when emails are off', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const send = vi.fn().mockRejectedValue(new MailDisabledError())
    await expect(
      mailNotify({ send }, 'ops@example.com', 'example.com')('s', 't'),
    ).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledExactlyOnceWith('Notify skipped (emails off)')
    expect(logged).not.toHaveBeenCalled()
  })

  it('logs only the error name when the send fails and never throws', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const send = vi.fn().mockRejectedValue(new Error('failed for ops@example.com'))
    await expect(
      mailNotify({ send }, 'ops@example.com', 'example.com')('s', 't'),
    ).resolves.toBeUndefined()
    expect(logged).toHaveBeenCalledExactlyOnceWith('Notify failed', 'Error')
    expect(log).not.toHaveBeenCalled()
  })
})
