export interface ListState {
  path: string
  params: Record<string, string>
}

function query(params: Record<string, string>): string {
  return Object.keys(params)
    .filter((key) => params[key] !== '')
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key] ?? '')}`)
    .join('&')
}

export function parseListHash(hash: string): ListState {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  const mark = raw.indexOf('?')
  const path = mark === -1 ? raw : raw.slice(0, mark)
  const params: Record<string, string> = {}
  if (mark !== -1) {
    for (const [key, value] of new URLSearchParams(raw.slice(mark + 1))) {
      if (value !== '') params[key] = value
    }
  }
  return { path, params }
}

export function listHash(state: ListState): string {
  const search = query(state.params)
  return search === '' ? `#${state.path}` : `#${state.path}?${search}`
}

export function apiPath(endpoint: string, params: Record<string, string>, cursor?: string): string {
  const search = query(params)
  const parts = cursor ? [search, `cursor=${encodeURIComponent(cursor)}`] : [search]
  const joined = parts.filter((part) => part !== '').join('&')
  return joined === '' ? endpoint : `${endpoint}?${joined}`
}
