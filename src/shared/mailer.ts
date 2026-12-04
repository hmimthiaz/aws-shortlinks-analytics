export interface InlineImage {
  contentId: string
  fileName: string
  contentType: string
  bytes: Uint8Array
}
export interface MailMessage {
  to: string
  subject: string
  text: string
  html?: string
  images?: InlineImage[]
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
