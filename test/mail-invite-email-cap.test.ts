import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import { inviteEmailCap } from '../src/mail/invite-email-cap.js'
import { settingsFromConfig, type RuntimeSettings } from '../src/shared/settings.js'

const config = loadConfig('test/fixtures/deploy.json')
const base = settingsFromConfig(config, { app: 'app.example.com' })
const settings = (inviteEmailsPerDay: number): RuntimeSettings => ({
  ...base,
  timeZone: 'Asia/Dubai',
  limits: { ...base.limits, inviteEmailsPerDay },
})
const NOW_MS = Date.parse('2026-12-03T21:00:00Z')
const KEY = { pk: 'COUNT#2026-12-04', sk: 'INVITE-EMAILS' }
const conditionFailure = () => new ConditionalCheckFailedException({ message: 'no', $metadata: {} })

describe('inviteEmailCap', () => {
  it('reserves with the exact update', async () => {
    const send = vi.fn().mockResolvedValue({})
    await expect(inviteEmailCap('t', send, settings(500)).reserve(NOW_MS)).resolves.toBe(true)
    const command = send.mock.calls[0]![0] as UpdateCommand
    expect(command).toBeInstanceOf(UpdateCommand)
    expect(command.input).toEqual({
      TableName: 't',
      Key: KEY,
      UpdateExpression: 'SET sent = if_not_exists(sent, :zero) + :one, #ttl = :ttl',
      ConditionExpression: 'attribute_not_exists(sent) OR sent < :cap',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':zero': 0, ':one': 1, ':cap': 500, ':ttl': 1796590800 },
    })
  })

  it('returns false at the cap', async () => {
    const send = vi.fn().mockRejectedValue(conditionFailure())
    await expect(inviteEmailCap('t', send, settings(500)).reserve(NOW_MS)).resolves.toBe(false)
  })

  it('propagates other errors', async () => {
    const send = vi.fn().mockRejectedValue(new Error('boom'))
    await expect(inviteEmailCap('t', send, settings(500)).reserve(NOW_MS)).rejects.toThrow('boom')
  })

  it('returns false without a call when the cap is zero', async () => {
    const send = vi.fn()
    await expect(inviteEmailCap('t', send, settings(0)).reserve(NOW_MS)).resolves.toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('refunds with the exact update and swallows a conditional failure', async () => {
    const send = vi.fn().mockResolvedValue({})
    await inviteEmailCap('t', send, settings(500)).refund(NOW_MS)
    expect((send.mock.calls[0]![0] as UpdateCommand).input).toEqual({
      TableName: 't',
      Key: KEY,
      UpdateExpression: 'SET sent = sent - :one',
      ConditionExpression: 'sent > :zero',
      ExpressionAttributeValues: { ':one': 1, ':zero': 0 },
    })
    const failing = vi.fn().mockRejectedValue(conditionFailure())
    await expect(
      inviteEmailCap('t', failing, settings(500)).refund(NOW_MS),
    ).resolves.toBeUndefined()
  })
})
