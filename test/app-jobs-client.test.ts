import type { InvokeCommand } from '@aws-sdk/client-lambda'
import { describe, expect, it, vi } from 'vitest'
import { lambdaStartJob } from '../functions/app/jobs-client.js'

const INPUT = { mode: 'sweep', entryId: 'abcdefghijkl' } as const

describe('lambdaStartJob', () => {
  it('invokes asynchronously with the input as payload', async () => {
    const send = vi.fn<(c: InvokeCommand) => Promise<{ StatusCode?: number }>>()
    send.mockResolvedValue({ StatusCode: 202 })
    await lambdaStartJob('jobs-fn', send)(INPUT)
    const input = send.mock.calls[0]![0].input
    expect(input.FunctionName).toBe('jobs-fn')
    expect(input.InvocationType).toBe('Event')
    expect(JSON.parse(new TextDecoder().decode(input.Payload as Uint8Array))).toEqual(INPUT)
  })

  it('rejects when Lambda does not accept the invoke', async () => {
    const send = vi.fn().mockResolvedValue({ StatusCode: 200 })
    await expect(lambdaStartJob('jobs-fn', send)(INPUT)).rejects.toThrow('Job not started')
  })
})
