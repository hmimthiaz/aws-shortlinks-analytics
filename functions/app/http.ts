import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'

export type Result = APIGatewayProxyStructuredResultV2
export const CSRF_HEADER = 'x-shortlinks-app'
const MAX_BODY_BYTES = 8192
export const ID_COOKIE = '__Host-shortlinks-id'
export const REFRESH_COOKIE = '__Host-shortlinks-refresh'
export const LOGIN_COOKIE = '__Host-shortlinks-login'
export type SameSite = 'Strict' | 'Lax'

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
}

const COOKIE_VALUE = /^[A-Za-z0-9._~-]*$/

function withCookies(result: Result, cookies?: string[]): Result {
  return cookies ? { ...result, cookies } : result
}

export function json(statusCode: number, body: unknown, cookies?: string[]): Result {
  return withCookies(
    { statusCode, headers: { ...JSON_HEADERS }, body: JSON.stringify(body) },
    cookies,
  )
}

export function errorResult(statusCode: number, error: string, message?: string): Result {
  return json(statusCode, message === undefined ? { error } : { error, message })
}

export function noContent(cookies?: string[]): Result {
  return withCookies({ statusCode: 204, headers: { 'cache-control': 'no-store' } }, cookies)
}

export function redirect(location: string, cookies?: string[]): Result {
  return withCookies(
    { statusCode: 302, headers: { location, 'cache-control': 'no-store' } },
    cookies,
  )
}

export function readCookies(event: APIGatewayProxyEventV2): Map<string, string> {
  const pairs = event.cookies ?? (event.headers?.cookie ?? '').split(';')
  const map = new Map<string, string>()
  for (const pair of pairs) {
    const trimmed = pair.trim()
    const index = trimmed.indexOf('=')
    if (index > 0) map.set(trimmed.slice(0, index), trimmed.slice(index + 1))
  }
  return map
}

export function setCookie(
  name: string,
  value: string,
  maxAgeSeconds: number,
  sameSite: SameSite,
): string {
  if (!name.startsWith('__Host-') || !COOKIE_VALUE.test(value)) throw new Error('Invalid cookie')
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAgeSeconds}`
}

export function clearCookie(name: string, sameSite: SameSite): string {
  return setCookie(name, '', 0, sameSite)
}

export function hasCsrfHeader(event: APIGatewayProxyEventV2): boolean {
  return event.headers?.[CSRF_HEADER] === '1'
}

export function readJsonBody(
  event: APIGatewayProxyEventV2,
  maxBytes = MAX_BODY_BYTES,
): { ok: true; value: unknown } | { ok: false } {
  if (!event.body) return { ok: true, value: undefined }
  const text = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body
  if (Buffer.byteLength(text, 'utf8') > maxBytes) return { ok: false }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}
