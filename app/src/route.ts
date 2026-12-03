export type Route =
  | { name: 'list' }
  | { name: 'new' }
  | { name: 'blocklist' }
  | { name: 'edit'; code: string }
  | { name: 'stats'; code: string }

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/')
  try {
    if (parts.length === 1 && parts[0] === 'new') return { name: 'new' }
    if (parts.length === 1 && parts[0] === 'blocklist') return { name: 'blocklist' }
    if (parts[0] === 'links' && parts[1]) {
      const code = decodeURIComponent(parts[1])
      if (parts.length === 2) return { name: 'edit', code }
      if (parts.length === 3 && parts[2] === 'stats') return { name: 'stats', code }
    }
  } catch {
    return { name: 'list' }
  }
  return { name: 'list' }
}
