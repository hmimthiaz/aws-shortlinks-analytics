import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

type Query = Record<string, { value: string; multiValue?: { value: string }[] }>
interface Redirect {
  statusCode: number
  headers: Record<string, { value: string }>
}

function load(file: string) {
  const source = readFileSync(join(__dirname, `../lib/cloudfront-functions/${file}`), 'utf8')
  const stub = { logCustomData: vi.fn() }
  const handler = runInNewContext(source.replace("import cf from 'cloudfront'", '') + '\nhandler', {
    cf: stub,
  }) as (event: unknown) => unknown
  return { handler, stub }
}

function request(host: string, uri: string, querystring: Query = {}) {
  return { request: { uri, querystring, headers: { host: { value: host } } } }
}

describe.each(['referrer-host.js', 'site-index.js'])('www redirect in %s', (file) => {
  const location = (host: string, uri: string, query?: Query) =>
    (load(file).handler(request(host, uri, query)) as Redirect).headers.location?.value

  it('answers www with a permanent redirect to the bare domain', () => {
    const result = load(file).handler(request('www.example.com', '/abc')) as Redirect
    expect(result.statusCode).toBe(301)
    expect(result.headers.location).toEqual({ value: 'https://example.com/abc' })
    expect(result.headers['cache-control']).toEqual({ value: 'max-age=3600' })
  })

  it('keeps repeated keys and encodes values', () => {
    const query = {
      x: { value: '1', multiValue: [{ value: '1' }, { value: '2' }] },
      y: { value: 'a b' },
    }
    expect(location('www.example.com', '/abc', query)).toBe(
      'https://example.com/abc?x=1&x=2&y=a%20b',
    )
  })

  it('gives the same location whether values arrive raw or decoded', () => {
    expect(location('www.example.com', '/abc', { y: { value: 'a%20b' } })).toBe(
      'https://example.com/abc?y=a%20b',
    )
    expect(location('www.example.com', '/abc', { y: { value: 'a+b' } })).toBe(
      'https://example.com/abc?y=a%20b',
    )
    expect(location('www.example.com', '/abc', { 'a%5B%5D': { value: 'Winter+Sale' } })).toBe(
      'https://example.com/abc?a%5B%5D=Winter%20Sale',
    )
  })

  it('encodes a stray percent sign', () => {
    expect(location('www.example.com', '/abc', { y: { value: '50%' } })).toBe(
      'https://example.com/abc?y=50%25',
    )
  })

  it('does not log the redirect as a visit', () => {
    const { handler, stub } = load(file)
    handler(request('www.example.com', '/abc'))
    expect(stub.logCustomData).not.toHaveBeenCalled()
  })

  it('treats the host name case-insensitively', () => {
    expect(location('WWW.Example.com', '/abc')).toBe('https://example.com/abc')
  })

  it('passes the bare domain through', () => {
    const event = request('example.com', '/site/')
    const result = load(file).handler(event) as { statusCode?: number }
    expect(result.statusCode).toBeUndefined()
    expect(result).toBe(event.request)
  })
})
