import { MAX_DESTINATION_LENGTH } from '../../../src/shared/destination.js'
import {
  CODE_PATTERN,
  MAX_CODE_LENGTH,
  MIN_CODE_LENGTH,
} from '../../../src/shared/link-code-rules.js'

const CODE_CHARACTERS = /^[A-Za-z0-9_-]*$/
const CODE_CHARACTERS_MESSAGE = 'Letters and digits, with single - or _ between them.'
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const GOOGLE_ID_PATTERN = /^\d{1,255}$/
const WHOLE_NUMBER_PATTERN = /^\d+$/
const DOMAIN_PATTERN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i
const MIN_REASON_LENGTH = 10
const MAX_EXTRA_INVITES = 100
const MAX_SHORT_REASON_LENGTH = 500

export function destinationError(value: string, domain: string): string {
  const text = value.trim()
  if (text === '') return 'Enter the address people should land on.'
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return 'That isn’t a full web address. Include https://'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return 'Only http:// and https:// addresses work.'
  }
  if (url.username !== '' || url.password !== '') {
    return 'Remove the username or password from the address.'
  }
  if (text.length > MAX_DESTINATION_LENGTH) return 'Keep it under 2,048 characters.'
  const host = url.hostname.replace(/\.$/, '').toLowerCase()
  const own = domain.toLowerCase()
  if (host === own || host.endsWith(`.${own}`)) return `Links can’t point back at ${domain}.`
  return ''
}

export function codeError(value: string): string {
  if (value === '') return ''
  if (!CODE_CHARACTERS.test(value)) return CODE_CHARACTERS_MESSAGE
  if (value.length < MIN_CODE_LENGTH || value.length > MAX_CODE_LENGTH)
    return 'Use 3–50 characters.'
  if (!CODE_PATTERN.test(value.toLowerCase())) return CODE_CHARACTERS_MESSAGE
  return ''
}

export function emailError(value: string): string {
  const text = value.trim()
  if (text === '') return 'Enter an email address.'
  if (!EMAIL_PATTERN.test(text)) return 'That doesn’t look like an email address.'
  return ''
}

export function reasonError(value: string, max: number): string {
  const length = value.trim().length
  if (length < MIN_REASON_LENGTH) return 'Write at least 10 characters.'
  if (length > max) return `Keep it under ${max} characters.`
  return ''
}

export function blockValueError(kind: 'email' | 'sub', value: string): string {
  if (kind === 'email') return emailError(value)
  return GOOGLE_ID_PATTERN.test(value.trim()) ? '' : 'A Google ID is digits only.'
}

export function extraInvitesError(value: string): string {
  const text = value.trim()
  if (!WHOLE_NUMBER_PATTERN.test(text) || Number(text) > MAX_EXTRA_INVITES) {
    return 'Use a whole number from 0 to 100.'
  }
  return ''
}

export function blocklistDomainError(value: string): string {
  const text = value.trim()
  if (text === '') return 'Enter a domain.'
  if (text.includes('://') || text.includes('/')) {
    return 'Enter just the domain, without https:// or a path.'
  }
  return DOMAIN_PATTERN.test(text) ? '' : 'That doesn’t look like a domain.'
}

export function shortReasonError(value: string, required: boolean): string {
  const text = value.trim()
  if (required && text === '') return 'Say why this is blocked.'
  if (text.length > MAX_SHORT_REASON_LENGTH) return 'Keep it under 500 characters.'
  return ''
}
