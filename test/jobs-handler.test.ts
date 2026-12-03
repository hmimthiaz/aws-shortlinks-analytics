import { ScanCommand } from '@aws-sdk/lib-dynamodb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DocSend } from '../functions/app/dynamo.js'
import { createJobHandler } from '../functions/jobs/handler.js'
import type { JobDeps } from '../functions/jobs/sweep.js'
import type { BlocklistStore } from '../src/check/blocklist.js'

const ENTRY_ID = 'abcdefghijkl'

function setup() {
  const send = vi.fn<DocSend>(() => Promise.resolve({ Items: [] }))
  const blocklist = {
    list: vi.fn(() => Promise.resolve([])),
    get: vi.fn(() =>
      Promise.resolve({
        entryId: ENTRY_ID,
        kind: 'domain' as const,
        value: 'evil.test',
        type: 'phishing' as const,
        reason: 'r',
        addedBy: 'u',
        createdAt: '2026-12-03T10:00:00.000Z',
        state: 'active' as const,
      }),
    ),
    draft: vi.fn(),
    activate: vi.fn(),
    remove: vi.fn(),
    setPreviewCount: vi.fn(() => Promise.resolve(undefined)),
    saveSweep: vi.fn(() => Promise.resolve(true)),
    finishSweep: vi.fn(() => Promise.resolve(undefined)),
  } satisfies BlocklistStore
  const deps: JobDeps = {
    tableName: 'T',
    send,
    blocklist,
    domain: 'example.com',
    limits: { blocklistCacheSeconds: 60, maxRedirectHops: 5 },
    now: () => Date.parse('2026-12-03T10:00:00.000Z'),
    sleep: vi.fn(() => Promise.resolve(undefined)),
  }
  return { deps, send, blocklist }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('createJobHandler', () => {
  it('dispatches a sweep and logs the result', async () => {
    const { deps, send, blocklist } = setup()
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const result = await createJobHandler(deps)({ mode: 'sweep', entryId: ENTRY_ID })
    expect(result).toEqual({ disabled: 0 })
    expect(send.mock.calls[0]![0]).toBeInstanceOf(ScanCommand)
    expect(deps.sleep).toHaveBeenCalledWith(60000)
    expect(blocklist.finishSweep).toHaveBeenCalledWith(ENTRY_ID, '2026-12-03T10:00:00.000Z', 0)
    expect(log).toHaveBeenCalledWith('Job finished', {
      mode: 'sweep',
      entryId: ENTRY_ID,
      disabled: 0,
    })
  })

  it.each([
    [{ mode: 'x' }],
    [{ mode: 'sweep', entryId: 'short' }],
    [{ mode: 'sweep', entryId: ENTRY_ID, extra: 1 }],
    [null],
  ])('rejects invalid input %j', async (event) => {
    const { deps, send } = setup()
    await expect(createJobHandler(deps)(event)).rejects.toThrow('Invalid job input')
    expect(send).not.toHaveBeenCalled()
  })
})
