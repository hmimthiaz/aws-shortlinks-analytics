// A person's Google display name and picture address, as shown in the app.
export interface Profile {
  name?: string
  picture?: string
}

const NAME_MAX_CHARS = 100
const PICTURE_MAX_CHARS = 2048
const PICTURE_HOST_SUFFIX = '.googleusercontent.com'
// Control and format characters, except the zero-width joiners (U+200C, U+200D) some scripts need.
const HIDDEN = /(?![‌‍])[\p{Cc}\p{Cf}]/gu

export function cleanName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const name = value.replace(HIDDEN, ' ').replace(/\s+/gu, ' ').trim()
  if (name === '') return undefined
  return Array.from(name).slice(0, NAME_MAX_CHARS).join('').trim()
}

export function cleanPicture(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > PICTURE_MAX_CHARS) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  const plain = url.username === '' && url.password === '' && url.port === ''
  if (url.protocol !== 'https:' || !plain || !url.hostname.endsWith(PICTURE_HOST_SUFFIX)) {
    return undefined
  }
  return value
}
