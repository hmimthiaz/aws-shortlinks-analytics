import { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createWebRisk,
  secretApiKey,
  type FetchFn,
  type SecretSend,
} from '../src/check/web-risk.js'

const URL_UNDER_TEST = 'https://evil.test/a?x=1&y=2'
const KEY = 'k&1'

function reply(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
}

function webRisk(fetchFn: FetchFn, apiKey: () => Promise<string> = () => Promise.resolve(KEY)) {
  return createWebRisk({ apiKey, timeoutMs: 1000, fetchFn })
}

afterEach(() => vi.restoreAllMocks())

describe('createWebRisk', () => {
  it('sends the lookup request with encoded uri and key and a timeout signal', async () => {
    const fetchFn = vi.fn<FetchFn>(() => Promise.resolve(reply({})))
    await webRisk(fetchFn).lookup(URL_UNDER_TEST)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const [requested, init] = fetchFn.mock.calls[0]!
    expect(requested).toBe(
      'https://webrisk.googleapis.com/v1/uris:search?threatTypes=MALWARE&threatTypes=SOCIAL_ENGINEERING&threatTypes=UNWANTED_SOFTWARE' +
        '&uri=https%3A%2F%2Fevil.test%2Fa%3Fx%3D1%26y%3D2&key=k%261',
    )
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('answers clean for an empty object', async () => {
    expect(await webRisk(() => Promise.resolve(reply({}))).lookup(URL_UNDER_TEST)).toEqual({
      ok: true,
      threats: [],
    })
  })

  it('answers a hit with the threat types', async () => {
    const body = { threat: { threatTypes: ['MALWARE'], expireTime: '2026-12-04T00:00:00Z' } }
    expect(await webRisk(() => Promise.resolve(reply(body))).lookup(URL_UNDER_TEST)).toEqual({
      ok: true,
      threats: ['MALWARE'],
    })
  })

  const failures: Array<[string, FetchFn, (() => Promise<string>)?]> = [
    ['status 429', () => Promise.resolve(reply({}, 429))],
    ['status 500', () => Promise.resolve(reply({}, 500))],
    ['invalid json', () => Promise.resolve(reply('not json'))],
    ['empty threat types', () => Promise.resolve(reply({ threat: { threatTypes: [] } }))],
    ['unknown keys', () => Promise.resolve(reply({ foo: 1 }))],
    ['null body', () => Promise.resolve(reply(null))],
    ['array body', () => Promise.resolve(reply([]))],
    ['timeout', () => Promise.reject(new DOMException('timeout', 'TimeoutError'))],
    [
      'key loader rejection',
      () => Promise.resolve(reply({})),
      () => Promise.reject(new Error('Web Risk key unavailable')),
    ],
  ]

  it.each(failures)(
    'fails on %s without logging the url or key',
    async (_name, fetchFn, apiKey) => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      expect(await webRisk(fetchFn, apiKey).lookup(URL_UNDER_TEST)).toEqual({ ok: false })
      expect(spy).toHaveBeenCalled()
      for (const call of spy.mock.calls) {
        expect(call[0]).toBe('Web Risk lookup failed')
        const logged = JSON.stringify(call)
        expect(logged).not.toContain('evil.test')
        expect(logged).not.toContain(KEY)
      }
    },
  )
})

describe('secretApiKey', () => {
  it('loads the key once and caches it', async () => {
    const send = vi.fn<SecretSend>(() => Promise.resolve({ SecretString: '{"apiKey":"abc"}' }))
    const apiKey = secretApiKey('shortlinks-example-com/web-risk', 1000, send)
    expect(await apiKey()).toBe('abc')
    expect(await apiKey()).toBe('abc')
    expect(send).toHaveBeenCalledTimes(1)
    const command = send.mock.calls[0]![0]
    expect(command).toBeInstanceOf(GetSecretValueCommand)
    expect(command.input.SecretId).toBe('shortlinks-example-com/web-risk')
  })

  it.each([{}, { SecretString: '{"apiKey":""}' }, { SecretString: '{"key":"x"}' }])(
    'rejects an unusable secret %j and retries on the next call',
    async (output) => {
      const send = vi.fn<SecretSend>(() => Promise.resolve(output))
      const apiKey = secretApiKey('shortlinks-example-com/web-risk', 1000, send)
      await expect(apiKey()).rejects.toThrow('Web Risk key unavailable')
      await expect(apiKey()).rejects.toThrow('Web Risk key unavailable')
      expect(send).toHaveBeenCalledTimes(2)
    },
  )
})
