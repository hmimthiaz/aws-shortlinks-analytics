export interface MailMessage {
  to: string
  subject: string
  text: string
  replyTo?: string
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
