import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

type Query = Record<string, { value: string; multiValue?: { value: string }[] }>
interface Response {
  statusCode: number
  headers: Record<string, { value: string }>
}

const source = readFileSync(
  join(__dirname, '../lib/cloudfront-functions/utm-passthrough.js'),
  'utf8',
)
const handler = runInNewContext(source + '\nhandler', {}) as (event: unknown) => Response

function run(location: string | undefined, querystring: Query, statusCode = 302): Response {
  const headers: Record<string, { value: string }> = location
    ? { location: { value: location } }
    : {}
  return handler({
    request: { uri: '/abc', querystring, headers: {} },
    response: { statusCode, headers },
  })
}

const tagged = (location: string, querystring: Query) =>
  run(location, querystring).headers.location?.value

describe('utm-passthrough function', () => {
  it('passes only utm tags to the destination', () => {
    expect(
      tagged('https://d.example/p', { utm_source: { value: 'news' }, x: { value: '1' } }),
    ).toBe('https://d.example/p?utm_source=news')
  })

  it('appends to an existing query and keeps the fragment last', () => {
    expect(tagged('https://d.example/p?a=1#top', { utm_medium: { value: 'email' } })).toBe(
      'https://d.example/p?a=1&utm_medium=email#top',
    )
  })

  it("keeps the destination's own value for a tag it already has", () => {
    expect(
      tagged('https://d.example/p?utm_source=keep', {
        utm_source: { value: 'other' },
        utm_term: { value: 't' },
      }),
    ).toBe('https://d.example/p?utm_source=keep&utm_term=t')
  })

  it('leaves signed destinations alone', () => {
    for (const location of [
      'https://b.s3.amazonaws.com/f?X-Amz-Signature=abc',
      'https://storage.googleapis.com/f?x-goog-signature=abc',
      'https://d.example/f?sig=abc',
      'https://d.example/f?Signature=abc',
    ]) {
      expect(tagged(location, { utm_source: { value: 'x' } })).toBe(location)
    }
  })

  it('recognises encoded parameter names in the destination', () => {
    expect(tagged('https://d.example/f?%73ig=abc', { utm_source: { value: 'x' } })).toBe(
      'https://d.example/f?%73ig=abc',
    )
    expect(tagged('https://d.example/p?utm%5Fsource=keep', { utm_source: { value: 'x' } })).toBe(
      'https://d.example/p?utm%5Fsource=keep',
    )
  })

  it('drops values that are not plain text', () => {
    for (const value of ['<script>', 'a'.repeat(101), '50%', 'a&b=c', '']) {
      expect(tagged('https://d.example/p', { utm_source: { value } }), value).toBe(
        'https://d.example/p',
      )
    }
  })

  it('reads a value the same whether it arrives raw or decoded', () => {
    for (const value of ['Winter%20Sale', 'Winter Sale', 'Winter+Sale']) {
      expect(tagged('https://d.example/p', { utm_campaign: { value } }), value).toBe(
        'https://d.example/p?utm_campaign=Winter%20Sale',
      )
    }
  })

  it('takes the first of repeated tags', () => {
    expect(
      tagged('https://d.example/p', {
        utm_source: { value: 'a', multiValue: [{ value: 'a' }, { value: 'b' }] },
      }),
    ).toBe('https://d.example/p?utm_source=a')
  })

  it('passes all five tags in a fixed order', () => {
    expect(
      tagged('https://d.example/p', {
        utm_content: { value: 'c' },
        utm_term: { value: 't' },
        utm_campaign: { value: 'k' },
        utm_medium: { value: 'm' },
        utm_source: { value: 's' },
      }),
    ).toBe('https://d.example/p?utm_source=s&utm_medium=m&utm_campaign=k&utm_term=t&utm_content=c')
  })

  it('only touches redirects with a location', () => {
    for (const status of [200, 404, 410]) {
      const response = run('https://d.example/p', { utm_source: { value: 'x' } }, status)
      expect(response.headers.location?.value).toBe('https://d.example/p')
    }
    expect(run(undefined, { utm_source: { value: 'x' } }).headers.location).toBeUndefined()
  })
})
