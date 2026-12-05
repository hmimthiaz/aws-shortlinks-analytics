import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { referrerFunctionCode } from '../lib/referrer-function.js'

const importLine = "import cf from 'cloudfront'"
const rawSource = readFileSync(
  join(__dirname, '../lib/cloudfront-functions/referrer-host.js'),
  'utf8',
)
const generated = referrerFunctionCode({ domain: 'example.com', mcpPublished: true })
const source = generated.replace(importLine, '')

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
    expect(generated).toContain(importLine)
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

interface Header {
  value: string
  multiValue?: { value: string }[]
}

function rewrite(uri: string, accept?: Header): string {
  const handler = runInNewContext(source + '\nhandler', {
    cf: { logCustomData: vi.fn() },
  }) as (event: unknown) => { uri: string }
  const headers = accept ? { accept } : {}
  return handler({ request: { uri, headers } }).uri
}

function accept(value: string): Header {
  return { value }
}

function lines(...values: string[]): Header {
  return { value: values[0] ?? '', multiValue: values.map((value) => ({ value })) }
}

function parts(count: number, markdownAt: number): string {
  return Array.from({ length: count }, (_, i) =>
    i + 1 === markdownAt ? 'text/markdown' : `text/x-${i}`,
  ).join(',')
}

describe('markdown negotiation', () => {
  it('rewrites each page to its Markdown copy', () => {
    expect(rewrite('/about', accept('text/markdown'))).toBe('/about.md')
    expect(rewrite('/', accept('text/markdown'))).toBe('/index.md')
    expect(rewrite('/mcp', accept('text/markdown'))).toBe('/mcp.md')
  })

  it('honours q values and ignores case', () => {
    expect(rewrite('/about', accept('text/html, text/markdown;q=0'))).toBe('/about')
    expect(rewrite('/about', accept('text/markdown;q=0.1'))).toBe('/about.md')
    expect(rewrite('/about', accept('TEXT/Markdown'))).toBe('/about.md')
    expect(rewrite('/about', accept('text/markdown;q=abc'))).toBe('/about')
  })

  it('rewrites once for a repeated media type', () => {
    expect(rewrite('/about', accept('text/html,text/markdown,text/markdown'))).toBe('/about.md')
  })

  it('reads every header line', () => {
    expect(rewrite('/about', lines('text/html', 'text/markdown'))).toBe('/about.md')
    expect(rewrite('/about', lines('text/html', 'text/markdown;q=0'))).toBe('/about')
  })

  it('reads at most 20 parts across all header lines', () => {
    expect(rewrite('/about', accept(parts(25, 25)))).toBe('/about')
    expect(rewrite('/about', lines(parts(15, 0), parts(15, 6)))).toBe('/about')
    expect(rewrite('/about', lines(parts(15, 0), parts(15, 5)))).toBe('/about.md')
  })

  it('leaves non-page paths and requests without Accept alone', () => {
    expect(rewrite('/k7f2qax', accept('text/markdown'))).toBe('/k7f2qax')
    expect(rewrite('/about')).toBe('/about')
    expect(rewrite('/about', accept('text/html'))).toBe('/about')
  })

  it('gives HTML and Markdown their own URIs in either request order', () => {
    const html = accept('text/html')
    const markdown = accept('text/markdown')
    expect([rewrite('/about', html), rewrite('/about', markdown)]).toEqual(['/about', '/about.md'])
    expect([rewrite('/about', markdown), rewrite('/about', html)]).toEqual(['/about.md', '/about'])
  })

  it('maps only published pages', () => {
    const unpublished = referrerFunctionCode({ domain: 'example.com', mcpPublished: false })
    expect(unpublished).toContain('"/about":"/about.md"')
    expect(unpublished).not.toContain('/mcp')
  })

  it('stays under the CloudFront Functions size limit', () => {
    expect(Buffer.byteLength(generated)).toBeLessThan(10_240)
  })
})
