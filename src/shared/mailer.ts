export interface MailMessage {
  to: string
  subject: string
  text: string
  tags?: Record<string, string>
}
export interface Mailer {
  send(message: MailMessage): Promise<void>
}

export class MailDisabledError extends Error {
  constructor() {
    super('Mail is disabled')
  }
}

export function disabledMailer(): Mailer {
  return {
    send(message) {
      console.info('Mail skipped', { kind: message.tags?.kind })
      return Promise.reject(new MailDisabledError())
    },
  }
}
