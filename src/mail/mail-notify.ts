import type { Mailer } from '../shared/mailer.js'
import type { Notify } from '../shared/notify.js'

export function mailNotify(mailer: Mailer, to: string, domain: string): Notify {
  return async (subject, text) => {
    console.log('Notify', subject)
    try {
      await mailer.send({ to, subject: `[${domain}] ${subject}`, text, tags: { kind: 'alert' } })
    } catch (error) {
      console.error('Notify failed', error instanceof Error ? error.name : 'unknown')
    }
  }
}
