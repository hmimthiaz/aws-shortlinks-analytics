import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import {
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { DocCommand, DocOutput, DocSend } from '../../functions/app/dynamo.js'

export type Item = Record<string, unknown>
type KeyLike = { pk?: unknown; sk?: unknown }
type Names = Record<string, string> | undefined
type Values = Record<string, unknown> | undefined

interface Conditioned {
  ConditionExpression?: string
  ExpressionAttributeNames?: Names
  ExpressionAttributeValues?: Values
}

// Runs before each command; an output it returns answers the command instead of the table.
type Hook = (command: DocCommand) => Promise<DocOutput | undefined> | DocOutput | undefined

const WRITES = [PutCommand, UpdateCommand, DeleteCommand, TransactWriteCommand, BatchWriteCommand]

const unsupported = (what: string | undefined): Error =>
  new Error(`unsupported expression: ${String(what)}`)

function ccf(): ConditionalCheckFailedException {
  return new ConditionalCheckFailedException({ message: 'condition failed', $metadata: {} })
}

function attributeName(token: string, names: Names): string {
  if (token.startsWith('#')) {
    const name = names?.[token]
    if (name === undefined) throw unsupported(token)
    return name
  }
  if (!/^[A-Za-z]\w*$/.test(token)) throw unsupported(token)
  return token
}

function value(token: string, values: Values): unknown {
  if (!token.startsWith(':') || values === undefined || !(token in values)) {
    throw unsupported(token)
  }
  return values[token]
}

// The exact condition strings the modules send; anything else throws.
function holds(item: Item | undefined, input: Conditioned): boolean {
  const names = input.ExpressionAttributeNames
  const values = input.ExpressionAttributeValues
  const a = (token: string) => item?.[attributeName(token, names)]
  const v = (token: string) => value(token, values)
  const memberUnchanged = () =>
    item !== undefined &&
    a('#s') === v(':active') &&
    a('#j') === v(':joined') &&
    a('#e') === v(':email')
  const unactivated = () =>
    item !== undefined &&
    a('#rh') === undefined &&
    a('#gs') === v(':s') &&
    String(a('#ca')) >= String(v(':joined'))
  switch (input.ConditionExpression) {
    case undefined:
      return true
    case 'attribute_not_exists(pk)':
      return item === undefined
    case 'attribute_exists(pk)':
      return item !== undefined
    case 'attribute_not_exists(#n) OR #n < :max':
      return a('#n') === undefined || Number(a('#n')) < Number(v(':max'))
    case 'attribute_not_exists(alertedAt)':
      return item?.alertedAt === undefined
    case '#g = :seenGrant':
      return item !== undefined && a('#g') === v(':seenGrant')
    case '#rg = :seenGen AND #exp = :seenExp':
      return item !== undefined && a('#rg') === v(':seenGen') && a('#exp') === v(':seenExp')
    case '#rg = :g AND #rh = :h':
      return item !== undefined && a('#rg') === v(':g') && a('#rh') === v(':h')
    case 'googleSub = :s':
      return item !== undefined && a('googleSub') === v(':s')
    case 'grantId = :g':
      return item !== undefined && a('grantId') === v(':g')
    case '#s = :active AND #j = :joined AND #e = :email AND attribute_not_exists(#f)':
      return memberUnchanged() && a('#f') === undefined
    case '#s = :active AND #j = :joined AND #e = :email AND #f = :fence':
      return memberUnchanged() && a('#f') === v(':fence')
    case 'attribute_not_exists(#rh) AND #gs = :s AND #ca >= :joined':
      return unactivated()
    case 'attribute_not_exists(#rh) AND #gs = :s AND #ca >= :joined AND #ca > :fence':
      return unactivated() && String(a('#ca')) > String(v(':fence'))
    case '#s IN (:f0)':
      return item !== undefined && a('#s') === v(':f0')
    case '#s IN (:f0) AND deletedAt = :seen AND deletedBy <> :admin AND deletedAt > :cutoff':
      return (
        item !== undefined &&
        a('#s') === v(':f0') &&
        a('deletedAt') === v(':seen') &&
        a('deletedBy') !== v(':admin') &&
        String(a('deletedAt')) > String(v(':cutoff'))
      )
    default:
      throw unsupported(input.ConditionExpression)
  }
}

// Splits on commas outside parentheses.
function parts(text: string): string[] {
  return text
    .split(/,(?![^(]*\))/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

// SET a = :v | SET a = if_not_exists(b, :v), ADD a :n, REMOVE a; nothing else.
function applyUpdate(item: Item, expression: string, names: Names, values: Values): void {
  const clauses = expression.split(/\b(SET|ADD|REMOVE)\s+/).map((c) => c.trim())
  if (clauses[0] !== '') throw unsupported(expression)
  for (let i = 1; i < clauses.length; i += 2) {
    const keyword = clauses[i]
    for (const part of parts(clauses[i + 1] ?? '')) {
      if (keyword === 'SET') {
        const match = /^(\S+) = (.+)$/.exec(part)
        if (!match) throw unsupported(part)
        const name = attributeName(match[1] ?? '', names)
        const rhs = match[2] ?? ''
        const ifNotExists = /^if_not_exists\((\S+), (:\w+)\)$/.exec(rhs)
        if (ifNotExists) {
          const source = attributeName(ifNotExists[1] ?? '', names)
          item[name] = item[source] ?? value(ifNotExists[2] ?? '', values)
        } else {
          item[name] = structuredClone(value(rhs, values))
        }
      } else if (keyword === 'ADD') {
        const match = /^(\S+) (:\w+)$/.exec(part)
        if (!match) throw unsupported(part)
        const name = attributeName(match[1] ?? '', names)
        const add = value(match[2] ?? '', values)
        if (typeof add !== 'number') throw unsupported(part)
        item[name] = Number(item[name] ?? 0) + add
      } else if (keyword === 'REMOVE') {
        delete item[attributeName(part, names)]
      } else {
        throw unsupported(expression)
      }
    }
  }
}

export function memoryTables() {
  const store = new Map<string, Item>()
  const log: DocCommand[] = []
  const cancellations: string[][] = []
  const id = (table: string | undefined, key: KeyLike | undefined) =>
    `${String(table)}|${String(key?.pk)}|${String(key?.sk)}`
  const read = (table: string | undefined, key: KeyLike | undefined): Item | undefined => {
    const item = store.get(id(table, key))
    return item === undefined ? undefined : structuredClone(item)
  }
  const write = (table: string | undefined, item: Item | KeyLike) =>
    store.set(id(table, item), structuredClone(item))

  const state = { hook: undefined as Hook | undefined, writes: 0 }

  function update(
    table: string | undefined,
    key: KeyLike | undefined,
    input: Conditioned & { UpdateExpression?: string },
  ): Item {
    const next: Item = read(table, key) ?? { ...key }
    if (input.UpdateExpression === undefined) throw unsupported(undefined)
    applyUpdate(
      next,
      input.UpdateExpression,
      input.ExpressionAttributeNames,
      input.ExpressionAttributeValues,
    )
    return next
  }

  function query(command: QueryCommand): DocOutput {
    const input = command.input
    if (input.FilterExpression !== undefined || input.ExclusiveStartKey !== undefined) {
      throw unsupported(input.FilterExpression)
    }
    const values = input.ExpressionAttributeValues
    const prefix = `${String(input.TableName)}|`
    const rows = [...store.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, item]) => structuredClone(item))
    let found: Item[]
    if (
      input.IndexName === undefined &&
      input.KeyConditionExpression === 'pk = :pk AND begins_with(sk, :slot)'
    ) {
      const pk = value(':pk', values)
      const begins = String(value(':slot', values))
      found = rows
        .filter((item) => item.pk === pk && String(item.sk).startsWith(begins))
        .sort((x, y) => String(x.sk).localeCompare(String(y.sk)))
    } else if (input.IndexName === 'gsi1' && input.KeyConditionExpression === 'gsi1pk = :pk') {
      const pk = value(':pk', values)
      found = rows
        .filter((item) => item.gsi1pk === pk)
        .sort((x, y) => String(x.gsi1sk).localeCompare(String(y.gsi1sk)))
      if (input.ScanIndexForward === false) found.reverse()
    } else {
      throw unsupported(input.KeyConditionExpression)
    }
    return { Items: found, Count: found.length }
  }

  function transact(command: TransactWriteCommand): DocOutput {
    const writes = command.input.TransactItems ?? []
    const codes = writes.map((entry) => {
      if (entry.Put) {
        const put = entry.Put
        return holds(read(put.TableName, put.Item), put)
      }
      const op = entry.Update ?? entry.Delete ?? entry.ConditionCheck
      if (!op) throw new Error('unsupported transaction item')
      return holds(read(op.TableName, op.Key), op)
    })
    if (codes.includes(false)) {
      const reasons = codes.map((ok) => (ok ? 'None' : 'ConditionalCheckFailed'))
      cancellations.push(reasons)
      throw new TransactionCanceledException({
        message: 'Transaction cancelled',
        $metadata: {},
        CancellationReasons: reasons.map((Code) => ({ Code })),
      })
    }
    for (const entry of writes) {
      if (entry.Put) write(entry.Put.TableName, entry.Put.Item ?? {})
      if (entry.Update) {
        write(
          entry.Update.TableName,
          update(entry.Update.TableName, entry.Update.Key, entry.Update),
        )
      }
      if (entry.Delete) store.delete(id(entry.Delete.TableName, entry.Delete.Key))
    }
    return {}
  }

  function run(command: DocCommand): DocOutput {
    if (command instanceof GetCommand) {
      return { Item: read(command.input.TableName, command.input.Key) }
    }
    if (command instanceof PutCommand) {
      const input = command.input
      if (!holds(read(input.TableName, input.Item), input)) throw ccf()
      write(input.TableName, input.Item ?? {})
      return {}
    }
    if (command instanceof UpdateCommand) {
      const input = command.input
      if (!holds(read(input.TableName, input.Key), input)) throw ccf()
      const next = update(input.TableName, input.Key, input)
      write(input.TableName, next)
      return input.ReturnValues === 'ALL_NEW' ? { Attributes: structuredClone(next) } : {}
    }
    if (command instanceof DeleteCommand) {
      const input = command.input
      const old = read(input.TableName, input.Key)
      if (!holds(old, input)) throw ccf()
      store.delete(id(input.TableName, input.Key))
      return input.ReturnValues === 'ALL_OLD' ? { Attributes: old } : {}
    }
    if (command instanceof QueryCommand) return query(command)
    if (command instanceof BatchGetCommand) {
      const responses: Record<string, Item[]> = {}
      for (const [table, request] of Object.entries(command.input.RequestItems ?? {})) {
        responses[table] = (request.Keys ?? []).flatMap((key) => {
          const item = read(table, key)
          return item === undefined ? [] : [item]
        })
      }
      return { Responses: responses }
    }
    if (command instanceof BatchWriteCommand) {
      for (const [table, requests] of Object.entries(command.input.RequestItems ?? {})) {
        for (const request of requests) {
          if (request.PutRequest) write(table, request.PutRequest.Item ?? {})
          else if (request.DeleteRequest) store.delete(id(table, request.DeleteRequest.Key))
          else throw new Error('unsupported batch write request')
        }
      }
      return {}
    }
    if (command instanceof TransactWriteCommand) return transact(command)
    throw new Error(`unsupported command: ${(command as object).constructor.name}`)
  }

  const send: DocSend = async (command) => {
    log.push(command)
    if (WRITES.some((type) => command instanceof type)) state.writes += 1
    const answered = await state.hook?.(command)
    if (answered) return answered
    return run(command)
  }

  return {
    send,
    log,
    cancellations,
    state,
    get: read,
    put: write,
    // Every item of a table, copied.
    items: (table: string): Item[] =>
      [...store.entries()]
        .filter(([key]) => key.startsWith(`${table}|`))
        .map(([, item]) => structuredClone(item)),
  }
}

export type MemoryTables = ReturnType<typeof memoryTables>
