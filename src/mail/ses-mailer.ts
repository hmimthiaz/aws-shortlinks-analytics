import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'
import { z } from 'zod'
import { MailDisabledError, type Mailer } from '../shared/mailer.js'

export type SesSend = (command: SendEmailCommand) => Promise<unknown>

const TAG_PATTERN = /^[A-Za-z0-9_-]{1,256}$/
const MAX_SUBJECT_LENGTH = 200
const REPLY_TO_FORBIDDEN = /[\r\n,;<>]/

export function liveSesSend(): SesSend {
  const client = new SESv2Client({ maxAttempts: 3 })
  return async (command) => await client.send(command)
}

export function sesMailer(
  options: { mailFrom: string; configurationSetName: string; emailsEnabled: boolean },
  send: SesSend,
): Mailer {
  return {
    async send({ to, subject, text, tags, replyTo }) {
      if (!options.emailsEnabled) {
        throw new MailDisabledError()
      }
      const tagEntries = Object.entries(tags ?? {})
      const valid =
        z.email().safeParse(to).success &&
        !/[\r\n]/.test(subject) &&
        subject.length <= MAX_SUBJECT_LENGTH &&
        (replyTo === undefined ||
          (z.email().safeParse(replyTo).success && !REPLY_TO_FORBIDDEN.test(replyTo))) &&
        tagEntries.every(([name, value]) => TAG_PATTERN.test(name) && TAG_PATTERN.test(value))
      if (!valid) {
        throw new Error('Invalid mail message')
      }
      await send(
        new SendEmailCommand({
          FromEmailAddress: options.mailFrom,
          Destination: { ToAddresses: [to] },
          ...(replyTo === undefined ? {} : { ReplyToAddresses: [replyTo] }),
          Content: {
            Simple: {
              Subject: { Data: subject, Charset: 'UTF-8' },
              Body: { Text: { Data: text, Charset: 'UTF-8' } },
            },
          },
          ConfigurationSetName: options.configurationSetName,
          EmailTags: tagEntries.map(([Name, Value]) => ({ Name, Value })),
        }),
      )
    },
  }
}
