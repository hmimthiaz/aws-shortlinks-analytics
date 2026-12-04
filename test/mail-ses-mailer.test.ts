import { SendEmailCommand } from '@aws-sdk/client-sesv2'
import { describe, expect, it, vi } from 'vitest'
import { sesMailer } from '../src/mail/ses-mailer.js'
import { MailDisabledError } from '../src/shared/mailer.js'

const options = {
  mailFrom: 'no-reply@mail.example.com',
  fromName: 'example.com',
  configurationSetName: 'shortlinks-example-com-mail',
  emailsEnabled: true,
}

describe('sesMailer', () => {
  it('sends one command with the exact input', async () => {
    const send = vi.fn().mockResolvedValue({})
    await sesMailer(options, send).send({
      to: 'a@example.org',
      subject: 'Hi',
      text: 'Body',
      tags: { kind: 'invite', inviter: '123' },
    })
    expect(send).toHaveBeenCalledTimes(1)
    const command = send.mock.calls[0]![0] as SendEmailCommand
    expect(command).toBeInstanceOf(SendEmailCommand)
    expect(command.input).toEqual({
      FromEmailAddress: '"example.com" <no-reply@mail.example.com>',
      Destination: { ToAddresses: ['a@example.org'] },
      Content: {
        Simple: {
          Subject: { Data: 'Hi', Charset: 'UTF-8' },
          Body: { Text: { Data: 'Body', Charset: 'UTF-8' } },
        },
      },
      ConfigurationSetName: 'shortlinks-example-com-mail',
      EmailTags: [
        { Name: 'kind', Value: 'invite' },
        { Name: 'inviter', Value: '123' },
      ],
    })
  })

  it('sends html and inline images when given', async () => {
    const send = vi.fn().mockResolvedValue({})
    await sesMailer(options, send).send({
      to: 'a@example.org',
      subject: 'Hi',
      text: 'Body',
      html: '<p>Hi</p>',
      images: [
        {
          contentId: 'brand-icon',
          fileName: 'icon.png',
          contentType: 'image/png',
          bytes: Uint8Array.of(1, 2, 3),
        },
      ],
    })
    const simple = (send.mock.calls[0]![0] as SendEmailCommand).input.Content?.Simple
    expect(simple?.Body).toEqual({
      Text: { Data: 'Body', Charset: 'UTF-8' },
      Html: { Data: '<p>Hi</p>', Charset: 'UTF-8' },
    })
    expect(simple?.Attachments).toEqual([
      {
        FileName: 'icon.png',
        ContentType: 'image/png',
        ContentDisposition: 'INLINE',
        ContentId: 'brand-icon',
        ContentTransferEncoding: 'BASE64',
        RawContent: Uint8Array.of(1, 2, 3),
      },
    ])
  })

  it.each([['a"b'], ['a\nb']])(
    'rejects a sender name with a quote or line break',
    async (fromName) => {
      const send = vi.fn()
      await expect(
        sesMailer({ ...options, fromName }, send).send({
          to: 'a@example.org',
          subject: 'Hi',
          text: 'b',
        }),
      ).rejects.toThrow('Invalid mail message')
      expect(send).not.toHaveBeenCalled()
    },
  )

  it('sends empty EmailTags without tags', async () => {
    const send = vi.fn().mockResolvedValue({})
    await sesMailer(options, send).send({ to: 'a@example.org', subject: 'Hi', text: 'Body' })
    expect((send.mock.calls[0]![0] as SendEmailCommand).input.EmailTags).toEqual([])
  })

  it('rejects when emails are disabled', async () => {
    const send = vi.fn()
    await expect(
      sesMailer({ ...options, emailsEnabled: false }, send).send({
        to: 'a@example.org',
        subject: 'Hi',
        text: 'Body',
      }),
    ).rejects.toBeInstanceOf(MailDisabledError)
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    ['header injection subject', { to: 'a@example.org', subject: 'a\r\nBcc: x@y', text: 'b' }],
    ['bad address', { to: 'nope', subject: 'Hi', text: 'b' }],
    ['long subject', { to: 'a@example.org', subject: 'x'.repeat(201), text: 'b' }],
    ['bad tag value', { to: 'a@example.org', subject: 'Hi', text: 'b', tags: { kind: 'a@b' } }],
    ['bad tag name', { to: 'a@example.org', subject: 'Hi', text: 'b', tags: { 'a b': 'x' } }],
  ])('rejects %s', async (_name, message) => {
    const send = vi.fn()
    await expect(sesMailer(options, send).send(message)).rejects.toThrow('Invalid mail message')
    expect(send).not.toHaveBeenCalled()
  })

  it('sends ReplyToAddresses only when replyTo is set', async () => {
    const send = vi.fn().mockResolvedValue({})
    const mailer = sesMailer(options, send)
    await mailer.send({ to: 'a@example.org', subject: 'Hi', text: 'b', replyTo: 'a@b.co' })
    await mailer.send({ to: 'a@example.org', subject: 'Hi', text: 'b' })
    expect((send.mock.calls[0]![0] as SendEmailCommand).input.ReplyToAddresses).toEqual(['a@b.co'])
    expect(send.mock.calls[1]![0] as SendEmailCommand).not.toHaveProperty('input.ReplyToAddresses')
  })

  it.each([
    ['CRLF injection', 'a@b.co\r\nBcc: x@y.z'],
    ['two addresses', 'a@b.co, c@d.e'],
    ['display name', 'Name <a@b.co>'],
    ['not an email', 'not-an-email'],
  ])('rejects replyTo with %s', async (_name, replyTo) => {
    const send = vi.fn()
    await expect(
      sesMailer(options, send).send({ to: 'a@example.org', subject: 'Hi', text: 'b', replyTo }),
    ).rejects.toThrow('Invalid mail message')
    expect(send).not.toHaveBeenCalled()
  })

  it('propagates SDK errors', async () => {
    const send = vi.fn().mockRejectedValue(new Error('boom'))
    await expect(
      sesMailer(options, send).send({ to: 'a@example.org', subject: 'Hi', text: 'b' }),
    ).rejects.toThrow('boom')
  })
})
