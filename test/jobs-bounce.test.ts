import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DocSend } from '../functions/app/dynamo.js'
import { bounceEvent, handleBounce } from '../functions/jobs/bounce.js'
import { createJobHandler } from '../functions/jobs/handler.js'
import type { JobDeps } from '../functions/jobs/sweep.js'
import { settingsFromConfig } from '../src/shared/settings.js'
import type { Notify } from '../src/shared/notify.js'

const settings = settingsFromConfig(loadConfig('test/fixtures/deploy.json'), {
  app: 'app.example.com',
})

function event(tags: Record<string, string[]>, bounceType = 'Permanent') {
  return bounceEvent.parse({
    source: 'aws.ses',
    'detail-type': 'Email Bounced',
    detail: {
      eventType: 'Bounce',
      bounce: { bounceType, bouncedRecipients: [{ emailAddress: 'x@example.org' }] },
      mail: { tags },
    },
  })
}

function setup(send: DocSend) {
  const notify = vi.fn<Notify>(() => Promise.resolve())
  return { notify, deps: { send, tableName: 'T', settings, notify, now: () => 1 } }
}

describe('handleBounce', () => {
  it('switches the inviter off and tells the admin', async () => {
    const send = vi.fn<DocSend>().mockResolvedValue({ Attributes: { email: 'm@example.com' } })
    const { deps, notify } = setup(send)
    expect(await handleBounce(event({ kind: ['invite'], inviter: ['42'] }), deps)).toBe(
      'switched_off',
    )
    expect((send.mock.calls[0]![0] as UpdateCommand).input).toEqual({
      TableName: 'T',
      Key: { pk: 'MEMBER#42', sk: 'PROFILE' },
      UpdateExpression: 'SET invitesOff = :bounce',
      ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(invitesOff)',
      ExpressionAttributeValues: { ':bounce': 'bounce' },
      ReturnValues: 'ALL_NEW',
    })
    expect(notify.mock.calls[0]![0]).toBe('Invites switched off for m@example.com')
    expect(notify.mock.calls[0]![1]).toContain(`${settings.appOrigin}/#/admin/members`)
  })

  it('does nothing on a replayed event', async () => {
    const send = vi
      .fn<DocSend>()
      .mockRejectedValue(new ConditionalCheckFailedException({ message: 'x', $metadata: {} }))
    const { deps, notify } = setup(send)
    expect(await handleBounce(event({ kind: ['invite'], inviter: ['42'] }), deps)).toBe(
      'already_off',
    )
    expect(notify).not.toHaveBeenCalled()
  })

  it('tells the admin when the admin invite bounced', async () => {
    const send = vi.fn<DocSend>()
    const { deps, notify } = setup(send)
    expect(await handleBounce(event({ kind: ['invite'] }), deps)).toBe('admin')
    expect(send).not.toHaveBeenCalled()
    expect(notify.mock.calls[0]![0]).toBe('Your invite to x@example.org bounced')
  })

  it.each([
    [{ kind: ['invite'], inviter: ['42'] }, 'Transient'],
    [{ kind: ['welcome'], inviter: ['42'] }, 'Permanent'],
    [{ kind: ['invite'], inviter: ['x'] }, 'Permanent'],
  ])('ignores %j %s', async (tags, type) => {
    const send = vi.fn<DocSend>()
    const { deps, notify } = setup(send)
    expect(await handleBounce(event(tags, type), deps)).toBe('ignored')
    expect(send).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  it('does not route other SES events through the handler', async () => {
    const send = vi.fn<DocSend>()
    const { deps } = setup(send)
    const handler = createJobHandler({} as JobDeps, undefined, deps)
    await expect(
      handler({ source: 'aws.ses', 'detail-type': 'Email Delivered', detail: {} }),
    ).rejects.toThrow('Invalid job input')
    expect(send).not.toHaveBeenCalled()
  })
})
