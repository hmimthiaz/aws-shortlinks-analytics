export type Route =
  | { name: 'list' }
  | { name: 'new' }
  | { name: 'blocklist' }
  | { name: 'invites' }
  | { name: 'account' }
  | { name: 'edit'; code: string }
  | { name: 'stats'; code: string }
  | { name: 'adminLinks' }
  | { name: 'adminRequests'; state: 'pending' | 'rejected' }
  | { name: 'adminMembers'; status: 'active' | 'blocked' | 'deleted' }
  | { name: 'adminMember'; sub: string }
  | { name: 'adminBlocks' }

const MEMBER_STATUSES = ['active', 'blocked', 'deleted'] as const

function parseAdminRoute(parts: string[]): Route {
  const [, area, second, third] = parts
  if (parts.length === 2 && area === 'links') return { name: 'adminLinks' }
  if (parts.length === 2 && area === 'blocks') return { name: 'adminBlocks' }
  if (area === 'requests') {
    if (parts.length === 2) return { name: 'adminRequests', state: 'pending' }
    if (parts.length === 3 && second === 'rejected')
      return { name: 'adminRequests', state: 'rejected' }
  }
  if (area === 'members') {
    if (parts.length === 2) return { name: 'adminMembers', status: 'active' }
    if (parts.length === 3 && second && /^\d+$/.test(second))
      return { name: 'adminMember', sub: second }
    const status = MEMBER_STATUSES.find((s) => s === third)
    if (parts.length === 4 && second === 'status' && status) return { name: 'adminMembers', status }
  }
  return { name: 'list' }
}

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/')
  try {
    if (parts.length === 1 && parts[0] === 'new') return { name: 'new' }
    if (parts.length === 1 && parts[0] === 'invites') return { name: 'invites' }
    if (parts.length === 1 && parts[0] === 'account') return { name: 'account' }
    if (parts.length === 1 && parts[0] === 'blocklist') return { name: 'blocklist' }
    if (parts[0] === 'admin') return parseAdminRoute(parts)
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
