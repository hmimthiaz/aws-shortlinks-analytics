import type { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager'
import { describe, expect, it, vi } from 'vitest'
import { addressDigest, createAddressKeyLoader } from '../src/shared/address-key.js'

const ID = 'shortlinks-example-com/address-key'

describe('addressDigest', () => {
  it('matches the known vector', () => {
    expect(addressDigest('test-key', 'johnsmith@gmail.com')).toBe(
      '8cI9AhthAZFYDJ8htLqJOjjaO3B4Vwct0LbtouYVYH0',
    )
  })

  it('changes with the key', () => {
    expect(addressDigest('other', 'johnsmith@gmail.com')).not.toBe(
      addressDigest('test-key', 'johnsmith@gmail.com'),
    )
  })
})

describe('createAddressKeyLoader', () => {
  it('caches the secret across calls', async () => {
    const send = vi.fn().mockResolvedValue({ SecretString: 'k'.repeat(64) })
    const load = createAddressKeyLoader(ID, send)
    expect(await load()).toBe('k'.repeat(64))
    await load()
    expect(send).toHaveBeenCalledTimes(1)
    expect((send.mock.calls[0]?.[0] as GetSecretValueCommand).input).toEqual({ SecretId: ID })
  })

  it('retries after a rejection', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ SecretString: 'k'.repeat(64) })
    const load = createAddressKeyLoader(ID, send)
    await expect(load()).rejects.toThrow('boom')
    await expect(load()).resolves.toBe('k'.repeat(64))
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('rejects an empty secret', async () => {
    const load = createAddressKeyLoader(ID, vi.fn().mockResolvedValue({}))
    await expect(load()).rejects.toThrow('Address key secret is empty')
  })
})
