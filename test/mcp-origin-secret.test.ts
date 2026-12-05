import {
  type GetSecretValueCommand,
  ResourceNotFoundException,
} from '@aws-sdk/client-secrets-manager'
import { describe, expect, it, vi } from 'vitest'
import { createOriginSecretsLoader } from '../functions/mcp/origin-secret.js'

const missing = () => new ResourceNotFoundException({ message: 'no stage', $metadata: {} })

function setup(stages: Record<string, string | Error>) {
  let clock = 1_000_000
  const send = vi.fn((command: GetSecretValueCommand) => {
    expect(command.input.SecretId).toBe('origin-secret')
    const value = stages[command.input.VersionStage ?? '']
    if (value instanceof Error) return Promise.reject(value)
    return Promise.resolve({ SecretString: value })
  })
  const load = createOriginSecretsLoader('origin-secret', send, () => clock)
  return { send, load, advance: (ms: number) => (clock += ms) }
}

describe('createOriginSecretsLoader', () => {
  it('returns the current then the previous value', async () => {
    const { load, send } = setup({ AWSCURRENT: 'new', AWSPREVIOUS: 'old' })
    await expect(load()).resolves.toEqual(['new', 'old'])
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('skips a stage that does not exist', async () => {
    const { load } = setup({ AWSCURRENT: 'new', AWSPREVIOUS: missing() })
    await expect(load()).resolves.toEqual(['new'])
  })

  it('caches for 300 s, then reloads', async () => {
    const { load, send, advance } = setup({ AWSCURRENT: 'new', AWSPREVIOUS: 'old' })
    await load()
    advance(299_999)
    await expect(load()).resolves.toEqual(['new', 'old'])
    expect(send).toHaveBeenCalledTimes(2)
    advance(1)
    await load()
    expect(send).toHaveBeenCalledTimes(4)
  })

  it('rejects when no stage has a value and tries again next time', async () => {
    const { load, send } = setup({ AWSCURRENT: missing(), AWSPREVIOUS: missing() })
    await expect(load()).rejects.toThrow()
    await expect(load()).rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(4)
  })

  it('rethrows other errors', async () => {
    const { load } = setup({ AWSCURRENT: new Error('denied'), AWSPREVIOUS: 'old' })
    await expect(load()).rejects.toThrow('denied')
  })
})
