import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { describe, expect, it } from 'vitest'
import {
  ID_COOKIE,
  LOGIN_COOKIE,
  clearCookie,
  errorResult,
  hasCsrfHeader,
  json,
  noContent,
  readCookies,
  readJsonBody,
  redirect,
  setCookie,
} from '../functions/admin/http.js'

function event(parts: Record<string, unknown> = {}): APIGatewayProxyEventV2 {
  return {
    rawPath: '/',
    requestContext: { http: { method: 'POST' } },
    ...parts,
  } as unknown as APIGatewayProxyEventV2
}

describe('responses', () => {
  it('json sets the pinned headers and optional cookies', () => {
    const result = json(200, { a: 1 })
    expect(result.statusCode).toBe(200)
    expect(result.body).toBe('{"a":1}')
    expect(result.headers).toEqual({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    })
    expect('cookies' in result).toBe(false)
    expect(json(200, {}, ['x']).cookies).toEqual(['x'])
  })

  it('errorResult builds the error body', () => {
    expect(errorResult(404, 'not_found').body).toBe('{"error":"not_found"}')
    expect(errorResult(400, 'bad', 'why').body).toBe('{"error":"bad","message":"why"}')
  })

  it('redirect and noContent', () => {
    const r = redirect('/x')
    expect(r.statusCode).toBe(302)
    expect(r.headers).toEqual({ location: '/x', 'cache-control': 'no-store' })
    const n = noContent()
    expect(n.statusCode).toBe(204)
    expect(n.body).toBeUndefined()
  })
})

describe('cookies', () => {
  it('setCookie formats and validates', () => {
    expect(setCookie(ID_COOKIE, 'a.b-c_d', 3600, 'Strict')).toBe(
      '__Host-shortlinks-id=a.b-c_d; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=3600',
    )
    expect(() => setCookie('id', 'x', 1, 'Lax')).toThrow('Invalid cookie')
    expect(() => setCookie(ID_COOKIE, 'a;b', 1, 'Lax')).toThrow('Invalid cookie')
  })

  it('clearCookie expires the cookie', () => {
    expect(clearCookie(LOGIN_COOKIE, 'Lax').endsWith('SameSite=Lax; Max-Age=0')).toBe(true)
  })

  it('readCookies reads event.cookies, the header, or nothing', () => {
    const a = readCookies(event({ cookies: ['a=1', 'b=x=y'] }))
    expect(a.get('a')).toBe('1')
    expect(a.get('b')).toBe('x=y')
    const b = readCookies(event({ headers: { cookie: 'a=1; b=2' } }))
    expect(b.get('a')).toBe('1')
    expect(b.get('b')).toBe('2')
    expect(readCookies(event()).size).toBe(0)
  })
})

describe('hasCsrfHeader', () => {
  it('is true only for 1', () => {
    expect(hasCsrfHeader(event({ headers: { 'x-shortlinks-admin': '1' } }))).toBe(true)
    expect(hasCsrfHeader(event({ headers: { 'x-shortlinks-admin': '0' } }))).toBe(false)
    expect(hasCsrfHeader(event({ headers: {} }))).toBe(false)
    expect(hasCsrfHeader(event())).toBe(false)
  })
})

describe('readJsonBody', () => {
  it('parses plain and base64 bodies', () => {
    expect(readJsonBody(event({ body: '{"a":1}' }))).toEqual({ ok: true, value: { a: 1 } })
    const body = Buffer.from('{"a":1}').toString('base64')
    expect(readJsonBody(event({ body, isBase64Encoded: true }))).toEqual({
      ok: true,
      value: { a: 1 },
    })
  })

  it('rejects invalid and oversized bodies', () => {
    expect(readJsonBody(event({ body: '{' }))).toEqual({ ok: false })
    const big = JSON.stringify('x'.repeat(8191))
    expect(Buffer.byteLength(big)).toBe(8193)
    expect(readJsonBody(event({ body: big }))).toEqual({ ok: false })
  })

  it('treats a missing body as undefined', () => {
    expect(readJsonBody(event())).toEqual({ ok: true, value: undefined })
  })
})
