import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

interface Request {
  uri: string
  querystring: Record<string, { value: string }>
}

const source = readFileSync(join(__dirname, '../lib/cloudfront-functions/app-routes.js'), 'utf8')
const handler = runInNewContext(source + '\nhandler', {}) as (event: unknown) => Request

function run(uri: string): Request {
  return handler({ request: { uri, querystring: { request: { value: 'abc' } } } })
}

describe('app routes function', () => {
  it('serves the app page for /connect and keeps the query string', () => {
    const result = run('/connect')
    expect(result.uri).toBe('/index.html')
    expect(result.querystring).toEqual({ request: { value: 'abc' } })
  })

  it('leaves /connect/ and / alone', () => {
    expect(run('/connect/').uri).toBe('/connect/')
    expect(run('/').uri).toBe('/')
  })
})
