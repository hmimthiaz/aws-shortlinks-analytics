import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  DynamoDBDocumentClient,
  type BatchGetCommand,
  type BatchWriteCommand,
  type DeleteCommand,
  type GetCommand,
  type PutCommand,
  type QueryCommand,
  type ScanCommand,
  type TransactWriteCommand,
  type UpdateCommand,
} from '@aws-sdk/lib-dynamodb'

export type DocCommand =
  | BatchGetCommand
  | BatchWriteCommand
  | DeleteCommand
  | GetCommand
  | PutCommand
  | UpdateCommand
  | ScanCommand
  | QueryCommand
  | TransactWriteCommand

export interface DocOutput {
  Item?: Record<string, unknown>
  Items?: Record<string, unknown>[]
  Attributes?: Record<string, unknown>
  LastEvaluatedKey?: Record<string, unknown>
  Count?: number
  UnprocessedItems?: Record<string, Record<string, unknown>[]>
  Responses?: Record<string, Record<string, unknown>[]>
  UnprocessedKeys?: Record<string, { Keys?: Record<string, unknown>[] }>
}

export type DocSend = (command: DocCommand) => Promise<DocOutput>

export function liveDocSend(maxAttempts = 3): DocSend {
  const doc = DynamoDBDocumentClient.from(
    new DynamoDBClient({ maxAttempts, requestHandler: { requestTimeout: 2000 } }),
  )
  return async (command) => await doc.send(command as GetCommand)
}

/** Rethrows anything but a failed condition check, which the caller treats as expected. */
export function ignoreConditionFailed(error: unknown): void {
  if (!(error instanceof ConditionalCheckFailedException)) throw error
}
