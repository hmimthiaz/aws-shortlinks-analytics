export const CSRF_HEADER = 'x-shortlinks-admin'

export interface ApiResponse {
  status: number
  body: unknown
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function send(
  fetchFn: FetchLike,
  path: string,
  method: string,
  body: unknown,
): Promise<Response> {
  const headers: Record<string, string> = {}
  const init: RequestInit = { method, credentials: 'same-origin', headers }
  if (method !== 'GET') {
    const text = body === undefined ? '' : JSON.stringify(body)
    headers[CSRF_HEADER] = '1'
    headers['x-amz-content-sha256'] = await sha256Hex(text)
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      init.body = text
    }
  }
  return fetchFn(path, init)
}

async function toResult(res: Response): Promise<ApiResponse> {
  const isJson = (res.headers.get('content-type') ?? '').includes('application/json')
  return { status: res.status, body: isJson ? await res.json() : undefined }
}

async function request(
  fetchFn: FetchLike,
  path: string,
  options: { method?: string; body?: unknown },
): Promise<ApiResponse> {
  const method = options.method ?? 'GET'
  const res = await send(fetchFn, path, method, options.body)
  if (res.status !== 401 || path.startsWith('/api/auth/')) return toResult(res)
  const refresh = await send(fetchFn, '/api/auth/refresh', 'POST', undefined)
  if (refresh.status === 204) return toResult(await send(fetchFn, path, method, options.body))
  return toResult(refresh.status === 401 ? res : refresh)
}

export async function api(
  path: string,
  options: { method?: string; body?: unknown } = {},
  fetchFn: FetchLike = (input, init) => globalThis.fetch(input, init),
): Promise<ApiResponse> {
  try {
    return await request(fetchFn, path, options)
  } catch {
    return { status: 0, body: undefined }
  }
}
