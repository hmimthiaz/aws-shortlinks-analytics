import { afterEach, describe, expect, it, vi } from 'vitest'
import { mailNotify } from '../src/mail/mail-notify.js'
import { MailDisabledError } from '../src/shared/mailer.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('mailNotify', () => {
  it('logs and emails the admin', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const send = vi.fn().mockResolvedValue(undefined)
    await mailNotify({ send }, 'ops@example.com', 'example.com')('Daily limit', 't')
    expect(send).toHaveBeenCalledWith({
      to: 'ops@example.com',
      subject: '[example.com] Daily limit',
      text: 't',
      tags: { kind: 'alert' },
    })
    expect(console.log).toHaveBeenCalledWith('Notify sent')
    expect(console.log).not.toHaveBeenCalledWith(expect.anything(), expect.anything())
  })

  it.each([new MailDisabledError(), new Error('x')])('never throws on %s', async (error) => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const send = vi.fn().mockRejectedValue(error)
    await expect(
      mailNotify({ send }, 'ops@example.com', 'example.com')('s', 't'),
    ).resolves.toBeUndefined()
    expect(logged).toHaveBeenCalledWith('Notify failed', error.name)
  })
})
