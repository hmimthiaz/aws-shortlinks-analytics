import { errorName } from '../shared/error-name.js'
import { MailDisabledError, type Mailer } from '../shared/mailer.js'
import type { Notify } from '../shared/notify.js'

export function mailNotify(mailer: Mailer, to: string, domain: string): Notify {
  return async (subject, text) => {
    try {
      await mailer.send({
        to,
        subject: `[${domain}] ${subject}`,
        text: `${text}\n\n—\nSent by ${domain} to the admin alert address.`,
        tags: { kind: 'alert' },
      })
      console.log('Notify sent')
    } catch (error) {
      if (error instanceof MailDisabledError) {
        console.log('Notify skipped (emails off)')
      } else {
        console.error('Notify failed', errorName(error))
      }
    }
  }
}
