import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import {
  linkStateOf,
  livePreflightDeps,
  mcpPreflight,
  shouldPreflight,
  type LinkState,
  type PreflightDeps,
} from '../scripts/mcp-preflight.js'

const config = loadConfig('test/fixtures/deploy-mcp.json')
const days = config.limits.deletedLinkRecoveryDays

function deps(state: LinkState, missing: string[] = []): PreflightDeps {
  return {
    linkState: vi.fn(() => Promise.resolve(state)),
    secretExists: vi.fn((name: string) => Promise.resolve(!missing.includes(name))),
  }
}

describe('mcpPreflight', () => {
  it('passes when nothing is wrong and checks the mcp code and both secrets', async () => {
    const d = deps('none')
    await expect(mcpPreflight(config, d)).resolves.toBeUndefined()
    expect(d.linkState).toHaveBeenCalledWith('mcp')
    expect(d.secretExists).toHaveBeenCalledWith('shortlinks-example-com/mcp-origin')
    expect(d.secretExists).toHaveBeenCalledWith('shortlinks-example-com/mcp-token')
  })

  it('allows a purged tombstone', async () => {
    await expect(mcpPreflight(config, deps('purged'))).resolves.toBeUndefined()
  })

  it('refuses a live link', async () => {
    const error = await mcpPreflight(config, deps('live')).catch((e: Error) => e)
    expect((error as Error).message).toContain('https://example.com/mcp')
    expect((error as Error).message).toContain(`${days} days`)
    expect((error as Error).message).toContain('at 03:00 Asia/Dubai')
  })

  it('refuses a recoverable link', async () => {
    await expect(mcpPreflight(config, deps('recoverable'))).rejects.toThrow(
      'The mcp short link is deleted but can still be restored. Wait until the daily cleanup purges it',
    )
  })

  it('lists every problem, one per line', async () => {
    const error = await mcpPreflight(
      config,
      deps('live', ['shortlinks-example-com/mcp-token']),
    ).catch((e: Error) => e)
    const lines = (error as Error).message.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('An mcp short link exists')
    expect(lines[1]).toBe(
      'Secret shortlinks-example-com/mcp-token is missing. Create it as in docs/deploy/21-mcp.md, then deploy again.',
    )
  })
})

describe('linkStateOf', () => {
  it('maps items to states', () => {
    expect(linkStateOf(undefined)).toBe('none')
    expect(linkStateOf({ status: 'removed' })).toBe('purged')
    expect(linkStateOf({ status: 'disabled', deletedAt: 'T' })).toBe('recoverable')
    expect(linkStateOf({ status: 'active' })).toBe('live')
    expect(linkStateOf({ status: 'disabled' })).toBe('live')
  })
})

describe('livePreflightDeps', () => {
  const secrets = (): Promise<unknown> => Promise.resolve({})

  it('reads the link consistently with a projection', async () => {
    const dynamo = vi.fn((c: unknown) => (void c, Promise.resolve({ Item: { status: 'removed' } })))
    const live = livePreflightDeps(config, { dynamo, secrets })
    await expect(live.linkState('mcp')).resolves.toBe('purged')
    const input = (dynamo.mock.calls[0]?.[0] as { input: Record<string, unknown> }).input
    expect(input.ConsistentRead).toBe(true)
    expect(input.ProjectionExpression).toBe('#s, deletedAt')
    expect(input.ExpressionAttributeNames).toEqual({ '#s': 'status' })
    expect(input.Key).toEqual({ pk: 'LINK#mcp', sk: 'LINK' })
  })

  it('treats a missing table as no link', async () => {
    const dynamo = (): Promise<{ Item?: unknown }> =>
      Promise.reject(Object.assign(new Error('x'), { name: 'ResourceNotFoundException' }))
    const live = livePreflightDeps(config, { dynamo, secrets })
    await expect(live.linkState('mcp')).resolves.toBe('none')
    await expect(mcpPreflight(config, live)).resolves.toBeUndefined()
  })

  it('propagates other errors', async () => {
    const dynamo = (): Promise<{ Item?: unknown }> =>
      Promise.reject(Object.assign(new Error('denied'), { name: 'AccessDeniedException' }))
    const live = livePreflightDeps(config, { dynamo, secrets })
    await expect(live.linkState('mcp')).rejects.toThrow('denied')
  })

  it('reports a missing secret and propagates other secret errors', async () => {
    const missing = (): Promise<unknown> =>
      Promise.reject(Object.assign(new Error('x'), { name: 'ResourceNotFoundException' }))
    const denied = (): Promise<unknown> =>
      Promise.reject(Object.assign(new Error('denied'), { name: 'AccessDeniedException' }))
    await expect(livePreflightDeps(config, { secrets }).secretExists('s')).resolves.toBe(true)
    await expect(livePreflightDeps(config, { secrets: missing }).secretExists('s')).resolves.toBe(
      false,
    )
    await expect(livePreflightDeps(config, { secrets: denied }).secretExists('s')).rejects.toThrow(
      'denied',
    )
  })
})

describe('shouldPreflight', () => {
  it('runs only for deploy or diff with MCP on', () => {
    const off = loadConfig('test/fixtures/deploy.json')
    expect(shouldPreflight(config, ['deploy', '--all'])).toBe(true)
    expect(shouldPreflight(config, ['diff'])).toBe(true)
    expect(shouldPreflight(config, ['synth'])).toBe(false)
    expect(shouldPreflight(off, ['deploy', '--all'])).toBe(false)
  })
})
