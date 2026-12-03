import { afterEach, describe, expect, it, vi } from 'vitest'
import { disabledMailer, MailDisabledError } from '../src/shared/mailer.js'

afterEach(() => vi.restoreAllMocks())

describe('disabledMailer', () => {
  it('rejects with MailDisabledError and logs only the kind', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    await expect(
      disabledMailer().send({
        to: 'a@x.test',
        subject: 's',
        text: 't',
        tags: { kind: 'invite' },
      }),
    ).rejects.toBeInstanceOf(MailDisabledError)
    expect(info).toHaveBeenCalledWith('Mail skipped', { kind: 'invite' })
    expect(JSON.stringify(info.mock.calls)).not.toContain('a@x.test')
  })
})
