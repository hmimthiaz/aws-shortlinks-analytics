export function shortUrl(code: string, hostname: string): string {
  const labels = hostname.split('.')
  return `https://${labels.slice(1).join('.')}/${code}`
}

const ERROR_TEXTS: Record<string, string> = {
  code_taken: 'That code is taken (codes are never reused).',
  code_generation_failed: 'Could not create a code. Try again.',
  link_removed: 'This link was deleted.',
  not_found: 'Link not found.',
  unavailable: 'Temporarily unavailable. Try again in a minute.',
  invalid_cursor: 'The list changed. Reload the page.',
}

export function errorText(status: number, body: unknown): string {
  const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  const code = typeof fields.error === 'string' ? fields.error : ''
  const message = typeof fields.message === 'string' && fields.message ? fields.message : ''
  if (code === 'invalid_destination' || code === 'invalid_code') {
    return message || 'Something went wrong.'
  }
  if (code === 'invalid_request' || code === 'invalid_range') return message || 'Check the form.'
  return ERROR_TEXTS[code] ?? 'Something went wrong.'
}

export function statsQuery(from: string, to: string): string {
  const params = new URLSearchParams()
  if (from) params.set('from', from)
  if (to) params.set('to', to)
  const text = params.toString()
  return text ? `?${text}` : ''
}
