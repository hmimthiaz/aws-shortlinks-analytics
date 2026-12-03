import { QueryCommand } from '@aws-sdk/lib-dynamodb'
import { digestAlert } from '../../src/mail/templates.js'
import type { RuntimeSettings } from '../../src/shared/settings.js'
import type { Notify } from '../../src/shared/notify.js'
import { INDEX_NAME } from '../../src/shared/table-keys.js'
import type { DocSend } from '../app/dynamo.js'

export interface MailJobDeps {
  send: DocSend
  tableName: string
  settings: RuntimeSettings
  notify: Notify
  now: () => number
}

export async function runDigest(deps: MailJobDeps): Promise<{ pending: number }> {
  const nowMs = deps.now()
  let pending = 0
  let startKey: Record<string, unknown> | undefined
  do {
    const out = await deps.send(
      new QueryCommand({
        TableName: deps.tableName,
        IndexName: INDEX_NAME,
        KeyConditionExpression: 'gsi1pk = :pk',
        FilterExpression: 'expiresAt > :now',
        ExpressionAttributeValues: { ':pk': 'REQUESTS#pending', ':now': nowMs },
        ProjectionExpression: 'pk',
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
    )
    pending += out.Items?.length ?? 0
    startKey = out.LastEvaluatedKey
  } while (startKey)
  if (pending > 0) {
    const mail = digestAlert(pending, deps.settings)
    await deps.notify(mail.subject, mail.text)
  }
  return { pending }
}
