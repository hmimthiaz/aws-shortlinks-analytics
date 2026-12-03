import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const importLine = "import cf from 'cloudfront'"
const rawSource = readFileSync(
  join(__dirname, '../lib/cloudfront-functions/referrer-host.js'),
  'utf8',
)
const source = rawSource.replace(importLine, '')

function run(refererValue?: string) {
  const stub = { logCustomData: vi.fn() }
  const handler = runInNewContext(source + '\nhandler', { cf: stub }) as (event: unknown) => unknown
  const request = {
    headers: refererValue ? { referer: { value: refererValue } } : {},
  }
  const result = handler({ request })
  return { stub, request, result }
}

function loggedHost(refererValue?: string) {
  const { stub } = run(refererValue)
  const call = stub.logCustomData.mock.calls.at(-1) as [string] | undefined
  return call?.[0]
}

describe('referrer-host function', () => {
  it('keeps the cloudfront import in the source', () => {
    expect(rawSource).toContain(importLine)
  })

  it('logs a lowercased host without path or query', () => {
    expect(loggedHost('https://www.Google.com/search?q=secret')).toBe('www.google.com')
  })

  it('drops userinfo and port', () => {
    expect(loggedHost('https://user:pw@example.com/abc')).toBe('example.com')
    expect(loggedHost('http://example.com:8080/x')).toBe('example.com')
  })

  it('accepts app schemes', () => {
    expect(loggedHost('android-app://com.slack/')).toBe('com.slack')
  })

  it('logs - for IPv4 literals', () => {
    expect(loggedHost('http://203.0.113.5/x')).toBe('-')
    expect(loggedHost('https://user@203.0.113.5:8443/x')).toBe('-')
  })

  it('logs - for IPv6 literals and malformed authorities', () => {
    expect(loggedHost('https://[::1]/x')).toBe('-')
    expect(loggedHost('https://exa mple.com/')).toBe('-')
  })

  it('logs - when there is no usable referrer', () => {
    expect(loggedHost()).toBe('-')
    expect(loggedHost('not a url')).toBe('-')
    expect(loggedHost('')).toBe('-')
  })

  it('returns the same request object', () => {
    const { request, result } = run('https://example.com/')
    expect(result).toBe(request)
  })

  it('calls logCustomData exactly once per run', () => {
    expect(run('https://example.com/').stub.logCustomData).toHaveBeenCalledTimes(1)
    expect(run().stub.logCustomData).toHaveBeenCalledTimes(1)
  })
})
