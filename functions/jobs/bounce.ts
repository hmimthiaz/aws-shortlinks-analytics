import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { z } from 'zod'
import { invitesOffAlert } from '../../src/mail/templates.js'
import type { MailJobDeps } from './digest.js'

export const bounceEvent = z.object({
  source: z.literal('aws.ses'),
  'detail-type': z.literal('Email Bounced'),
  detail: z.object({
    eventType: z.literal('Bounce'),
    bounce: z.object({
      bounceType: z.string(),
      bouncedRecipients: z.array(z.object({ emailAddress: z.string() })).min(1),
    }),
    mail: z.object({ tags: z.record(z.string(), z.array(z.string())).default({}) }),
  }),
})

export async function handleBounce(
  event: z.infer<typeof bounceEvent>,
  deps: MailJobDeps,
): Promise<'ignored' | 'admin' | 'switched_off' | 'already_off'> {
  const { bounce, mail } = event.detail
  if (mail.tags.kind?.[0] !== 'invite' || bounce.bounceType !== 'Permanent') return 'ignored'
  const bounced = bounce.bouncedRecipients.map((r) => r.emailAddress).join(', ')
  const inviter = mail.tags.inviter?.[0]
  if (inviter === undefined) {
    const alert = invitesOffAlert({ bounced }, deps.settings)
    await deps.notify(alert.subject, alert.text)
    return 'admin'
  }
  if (!/^\d{1,255}$/.test(inviter)) return 'ignored'
  try {
    const out = await deps.send(
      new UpdateCommand({
        TableName: deps.tableName,
        Key: { pk: 'MEMBER#' + inviter, sk: 'PROFILE' },
        UpdateExpression: 'SET invitesOff = :bounce',
        ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(invitesOff)',
        ExpressionAttributeValues: { ':bounce': 'bounce' },
        ReturnValues: 'ALL_NEW',
      }),
    )
    const memberEmail = out.Attributes?.email
    const alert = invitesOffAlert(
      {
        ...(typeof memberEmail === 'string' ? { memberEmail } : {}),
        bounced,
      },
      deps.settings,
    )
    await deps.notify(alert.subject, alert.text)
    return 'switched_off'
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return 'already_off'
    throw error
  }
}
