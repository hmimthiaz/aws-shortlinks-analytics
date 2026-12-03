import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FetcherInput } from '../src/check/fetcher-contract.js'
import {
  fetcherClientConfig,
  FetcherUnavailableError,
  lambdaFetcher,
  type InvokeSend,
} from '../src/check/invoke-fetcher.js'

const INPUT: FetcherInput = {
  url: 'https://secret.test/path?token=abc',
  domain: 'example.com',
  maxHops: 5,
  fetchTimeoutMs: 2000,
  budgetMs: 7000,
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

afterEach(() => vi.restoreAllMocks())

describe('lambdaFetcher', () => {
  it('builds its client with one attempt and the check budget as the request timeout', () => {
    expect(fetcherClientConfig(8000)).toEqual({
      maxAttempts: 1,
      requestHandler: { requestTimeout: 8000 },
    })
  })

  it('invokes the fetcher synchronously and returns its output', async () => {
    const send = vi.fn<InvokeSend>().mockResolvedValue({
      StatusCode: 200,
      Payload: encode('{"outcome":"reached","addresses":["https://a.test/"]}'),
    })
    const output = await lambdaFetcher('f', 8000, send)(INPUT)
    expect(output).toEqual({ outcome: 'reached', addresses: ['https://a.test/'] })
    const command = send.mock.calls[0]![0]
    expect(command.input.FunctionName).toBe('f')
    expect(command.input.InvocationType).toBe('RequestResponse')
    const payload = command.input.Payload as Uint8Array
    expect(JSON.parse(new TextDecoder().decode(payload))).toEqual(INPUT)
  })

  const failures: [string, () => ReturnType<InvokeSend>][] = [
    [
      'a function error',
      () => Promise.resolve({ StatusCode: 200, FunctionError: 'Unhandled', Payload: encode('{}') }),
    ],
    ['a non-200 status', () => Promise.resolve({ StatusCode: 500 })],
    ['a missing payload', () => Promise.resolve({ StatusCode: 200 })],
    ['a rejected send', () => Promise.reject(new Error(`boom ${INPUT.url}`))],
    ['bad JSON', () => Promise.resolve({ StatusCode: 200, Payload: encode('not json') })],
    [
      'a contract mismatch',
      () => Promise.resolve({ StatusCode: 200, Payload: encode('{"outcome":"x"}') }),
    ],
  ]

  it.each(failures)(
    'throws FetcherUnavailableError on %s without logging the URL',
    async (_, reply) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const send = vi.fn<InvokeSend>(reply)
      await expect(lambdaFetcher('f', 8000, send)(INPUT)).rejects.toBeInstanceOf(
        FetcherUnavailableError,
      )
      expect(error).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(error.mock.calls)).not.toContain('secret.test')
    },
  )

  it('logs the function error name', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const send = vi
      .fn<InvokeSend>()
      .mockResolvedValue({ StatusCode: 200, FunctionError: 'Unhandled', Payload: encode('{}') })
    await expect(lambdaFetcher('f', 8000, send)(INPUT)).rejects.toThrow(FetcherUnavailableError)
    expect(error).toHaveBeenCalledWith('Fetcher failed', { functionError: 'Unhandled' })
  })
})
