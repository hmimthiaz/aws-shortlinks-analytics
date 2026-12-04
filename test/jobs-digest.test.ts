import { QueryCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import { runDigest } from '../functions/jobs/digest.js'
import type { DocSend } from '../functions/app/dynamo.js'
import { loadConfig } from '../config/load.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import type { Notify } from '../src/shared/notify.js'

const settings = settingsFromConfig(loadConfig('test/fixtures/deploy.json'), {
  app: 'app.example.com',
})

function deps(send: DocSend) {
  const notify = vi.fn<Notify>(() => Promise.resolve())
  return { notify, deps: { send, tableName: 'T', settings, notify, now: () => 1000 } }
}

describe('runDigest', () => {
  it('sums pages and sends one email', async () => {
    const send = vi
      .fn<DocSend>()
      .mockResolvedValueOnce({ Items: [{ pk: 'a' }, { pk: 'b' }], LastEvaluatedKey: { pk: 'b' } })
      .mockResolvedValueOnce({ Items: [{ pk: 'c' }] })
    const { deps: d, notify } = deps(send)
    expect(await runDigest(d)).toEqual({ pending: 3 })
    const first = send.mock.calls[0]![0] as QueryCommand
    expect(first.input).toEqual({
      TableName: 'T',
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk',
      FilterExpression: 'expiresAt > :now',
      ExpressionAttributeValues: { ':pk': 'REQUESTS#pending', ':now': 1000 },
      ProjectionExpression: 'pk',
    })
    expect((send.mock.calls[1]![0] as QueryCommand).input.ExclusiveStartKey).toEqual({ pk: 'b' })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0]).toEqual(['3 requests to join are waiting', expect.any(String)])
  })

  it('sends nothing when none are pending', async () => {
    const { deps: d, notify } = deps(vi.fn<DocSend>().mockResolvedValue({ Items: [] }))
    expect(await runDigest(d)).toEqual({ pending: 0 })
    expect(notify).not.toHaveBeenCalled()
  })
})
