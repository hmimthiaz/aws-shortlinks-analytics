import { describe, expect, it } from 'vitest'
import { MailDisabledError } from '../src/shared/mailer.js'
import { disabledMailer } from './helpers/mailer.js'

describe('disabledMailer', () => {
  it('rejects with MailDisabledError', async () => {
    await expect(
      disabledMailer().send({ to: 'a@x.test', subject: 's', text: 't' }),
    ).rejects.toBeInstanceOf(MailDisabledError)
  })
})
