import { describe, expect, it } from 'vitest'
import { inlineImageMessage } from '../src/mail/mime.js'

let n = 0
const boundary = (): string => `b${++n}`

const message = {
  fromName: 'example.com',
  fromAddress: 'no-reply@mail.example.com',
  to: 'a@example.org',
  subject: 'Omar invited you to example.com',
  text: 'Hi — there',
  html: '<p>Hi — there</p>',
  images: [
    {
      contentId: 'brand-icon',
      fileName: 'icon.png',
      contentType: 'image/png',
      bytes: Uint8Array.of(1, 2, 3),
    },
  ],
}

function decode(raw: string, header: string): string {
  const start = raw.indexOf(header)
  const body = raw.slice(raw.indexOf('\r\n\r\n', start) + 4, raw.indexOf('\r\n--', start))
  return Buffer.from(body.replaceAll('\r\n', ''), 'base64').toString()
}

describe('inlineImageMessage', () => {
  n = 0
  const raw = inlineImageMessage(message, boundary)

  it('nests the image with the html inside the alternative', () => {
    const lines = raw.split('\r\n')
    expect(lines.filter((l) => l.startsWith('Content-Type:'))).toEqual([
      'Content-Type: multipart/alternative; boundary="alt-b1"',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Type: multipart/related; boundary="rel-b2"',
      'Content-Type: text/html; charset=UTF-8',
      'Content-Type: image/png; name="icon.png"',
    ])
    expect(raw).toContain(
      'Content-Disposition: inline; filename="icon.png"\r\nContent-ID: <brand-icon>',
    )
    expect(raw.endsWith('--alt-b1--\r\n')).toBe(true)
    expect(raw).toContain('--rel-b2--')
  })

  it('carries the text, html and image bytes unchanged', () => {
    expect(decode(raw, 'Content-Type: text/plain')).toBe('Hi — there')
    expect(decode(raw, 'Content-Type: text/html')).toBe('<p>Hi — there</p>')
    expect(raw).toContain('\r\nAQID\r\n')
  })

  it('encodes the sender name and subject as UTF-8 words', () => {
    expect(raw).toContain('From: =?UTF-8?B?ZXhhbXBsZS5jb20=?= <no-reply@mail.example.com>\r\n')
    expect(raw).toContain(
      `Subject: =?UTF-8?B?${Buffer.from(message.subject).toString('base64')}?=\r\n`,
    )
    expect(raw).not.toContain('Reply-To:')
  })

  it('splits a long subject into words of at most 75 characters without breaking a character', () => {
    const subject = 'محمد علي invited you to example.com — '.repeat(5)
    const long = inlineImageMessage({ ...message, subject }, boundary)
    const header = long.slice(long.indexOf('Subject: ') + 9, long.indexOf('\r\nMIME-Version'))
    const words = header.split('\r\n ')
    expect(words.length).toBeGreaterThan(1)
    for (const word of words) expect(word.length).toBeLessThanOrEqual(75)
    const decoded = words.map((w) => Buffer.from(w.slice(10, -2), 'base64').toString()).join('')
    expect(decoded).toBe(subject)
  })

  it('adds Reply-To when given', () => {
    expect(inlineImageMessage({ ...message, replyTo: 'r@example.org' }, boundary)).toContain(
      '\r\nReply-To: r@example.org\r\n',
    )
  })
})
