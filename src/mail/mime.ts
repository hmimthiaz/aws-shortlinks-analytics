import { randomUUID } from 'node:crypto'
import type { InlineImage } from '../shared/mailer.js'

const CRLF = '\r\n'
const ENCODED_WORD_BYTES = 45

/** RFC 2047 encoded words, split so no word exceeds the 75-character limit. */
function encodeHeader(value: string): string {
  const words: string[] = []
  let chunk = ''
  for (const char of value) {
    if (Buffer.byteLength(chunk + char) > ENCODED_WORD_BYTES) {
      words.push(chunk)
      chunk = ''
    }
    chunk += char
  }
  words.push(chunk)
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`).join(`${CRLF} `)
}

function base64Lines(bytes: Uint8Array): string {
  return (
    Buffer.from(bytes)
      .toString('base64')
      .match(/.{1,76}/g) ?? []
  ).join(CRLF)
}

function part(headers: string[], body: string): string {
  return [...headers, '', body].join(CRLF)
}

function multipart(boundary: string, parts: string[]): string {
  return [...parts.map((p) => `--${boundary}${CRLF}${p}`), `--${boundary}--`, ''].join(CRLF)
}

/**
 * A raw message that keeps inline images with the HTML they belong to:
 * alternative[text, related[html, images]]. Callers validate every header value first.
 */
export function inlineImageMessage(
  m: {
    fromName: string
    fromAddress: string
    to: string
    replyTo?: string
    subject: string
    text: string
    html: string
    images: InlineImage[]
  },
  boundary: () => string = () => randomUUID().replaceAll('-', ''),
): string {
  const outer = `alt-${boundary()}`
  const inner = `rel-${boundary()}`
  const textPart = part(
    ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64'],
    base64Lines(Buffer.from(m.text)),
  )
  const htmlPart = part(
    ['Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64'],
    base64Lines(Buffer.from(m.html)),
  )
  const imageParts = m.images.map((image) =>
    part(
      [
        `Content-Type: ${image.contentType}; name="${image.fileName}"`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: inline; filename="${image.fileName}"`,
        `Content-ID: <${image.contentId}>`,
      ],
      base64Lines(image.bytes),
    ),
  )
  const related = part(
    [`Content-Type: multipart/related; boundary="${inner}"`],
    multipart(inner, [htmlPart, ...imageParts]),
  )
  return part(
    [
      `From: ${encodeHeader(m.fromName)} <${m.fromAddress}>`,
      `To: ${m.to}`,
      ...(m.replyTo === undefined ? [] : [`Reply-To: ${m.replyTo}`]),
      `Subject: ${encodeHeader(m.subject)}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${outer}"`,
    ],
    multipart(outer, [textPart, related]),
  )
}
