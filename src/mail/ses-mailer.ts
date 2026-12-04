import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'
import { z } from 'zod'
import { MailDisabledError, type InlineImage, type Mailer } from '../shared/mailer.js'
import { inlineImageMessage } from './mime.js'

export type SesSend = (command: SendEmailCommand) => Promise<unknown>

const TAG_PATTERN = /^[A-Za-z0-9_-]{1,256}$/
export const MAX_SUBJECT_LENGTH = 200
const FROM_NAME_PATTERN = /^[^"\r\n\\]{1,100}$/
const REPLY_TO_FORBIDDEN = /[\r\n,;<>]/
const IMAGE_NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const IMAGE_TYPE_PATTERN = /^image\/[a-z0-9.+-]{1,32}$/

function validImage(image: InlineImage): boolean {
  return (
    IMAGE_NAME_PATTERN.test(image.contentId) &&
    IMAGE_NAME_PATTERN.test(image.fileName) &&
    IMAGE_TYPE_PATTERN.test(image.contentType)
  )
}

export function liveSesSend(): SesSend {
  const client = new SESv2Client({ maxAttempts: 3 })
  return async (command) => await client.send(command)
}

export function sesMailer(
  options: {
    mailFrom: string
    fromName: string
    configurationSetName: string
    emailsEnabled: boolean
  },
  send: SesSend,
): Mailer {
  return {
    async send({ to, subject, text, html, images, tags, replyTo }) {
      if (!options.emailsEnabled) {
        throw new MailDisabledError()
      }
      const tagEntries = Object.entries(tags ?? {})
      const inline = images ?? []
      const valid =
        FROM_NAME_PATTERN.test(options.fromName) &&
        z.email().safeParse(to).success &&
        !/[\r\n]/.test(subject) &&
        subject.length <= MAX_SUBJECT_LENGTH &&
        (replyTo === undefined ||
          (z.email().safeParse(replyTo).success && !REPLY_TO_FORBIDDEN.test(replyTo))) &&
        tagEntries.every(([name, value]) => TAG_PATTERN.test(name) && TAG_PATTERN.test(value)) &&
        (inline.length === 0 || html !== undefined) &&
        inline.every(validImage)
      if (!valid) {
        throw new Error('Invalid mail message')
      }
      const content =
        html !== undefined && inline.length > 0
          ? {
              Raw: {
                Data: Buffer.from(
                  inlineImageMessage({
                    fromName: options.fromName,
                    fromAddress: options.mailFrom,
                    to,
                    ...(replyTo === undefined ? {} : { replyTo }),
                    subject,
                    text,
                    html,
                    images: inline,
                  }),
                ),
              },
            }
          : {
              Simple: {
                Subject: { Data: subject, Charset: 'UTF-8' },
                Body: {
                  Text: { Data: text, Charset: 'UTF-8' },
                  ...(html === undefined ? {} : { Html: { Data: html, Charset: 'UTF-8' } }),
                },
              },
            }
      await send(
        new SendEmailCommand({
          FromEmailAddress: `"${options.fromName}" <${options.mailFrom}>`,
          Destination: { ToAddresses: [to] },
          ...(replyTo === undefined ? {} : { ReplyToAddresses: [replyTo] }),
          Content: content,
          ConfigurationSetName: options.configurationSetName,
          EmailTags: tagEntries.map(([Name, Value]) => ({ Name, Value })),
        }),
      )
    },
  }
}
