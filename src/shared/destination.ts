export const MAX_DESTINATION_LENGTH = 2048

export class DestinationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DestinationError'
  }
}

// Returns parsed.href; throws DestinationError with the messages above, same order of checks.
export function parseDestination(url: string, domain: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new DestinationError('Destination must be an http(s) URL.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DestinationError('Destination must be an http(s) URL.')
  }
  if (parsed.username || parsed.password) {
    throw new DestinationError('Destination must not contain a username or password.')
  }
  if (parsed.href.length > MAX_DESTINATION_LENGTH) {
    throw new DestinationError(`Destination must be at most ${MAX_DESTINATION_LENGTH} characters.`)
  }
  const host = parsed.hostname.replace(/\.$/, '')
  const own = domain.toLowerCase()
  if (host === own || host.endsWith('.' + own)) {
    throw new DestinationError(`Destination must not point at ${domain} or its subdomains.`)
  }
  return parsed.href
}
