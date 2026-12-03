import { MailDisabledError, type Mailer } from '../../src/shared/mailer.js'

export function disabledMailer(): Mailer {
  return { send: () => Promise.reject(new MailDisabledError()) }
}
