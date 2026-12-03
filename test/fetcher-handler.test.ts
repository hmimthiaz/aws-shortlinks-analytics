import { describe, expect, it } from 'vitest'
import { createFetcherHandler } from '../functions/fetcher/handler.js'

const valid = {
  url: 'https://a.test/',
  domain: 'example.com',
  maxHops: 5,
  fetchTimeoutMs: 2000,
  budgetMs: 8000,
}

const handler = createFetcherHandler({
  resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
  request: () => Promise.resolve({ status: 200 }),
  now: () => 0,
})

describe('fetcher handler', () => {
  it('follows a valid input', async () => {
    await expect(handler(valid)).resolves.toEqual({
      outcome: 'reached',
      addresses: ['https://a.test/'],
    })
  })

  it.each([{ url: 1 }, {}, { ...valid, extra: 1 }, { ...valid, maxHops: -1 }])(
    'rejects invalid input %j',
    async (event) => {
      await expect(handler(event)).rejects.toThrow('Invalid fetcher input')
    },
  )
})
