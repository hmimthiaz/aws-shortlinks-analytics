import { z } from 'zod'
import { CONTACT_TOPICS, type ContactTopic, type MessageView } from '../../src/shared/contact.js'
import { MESSAGES_INDEX_PK } from '../../src/shared/table-keys.js'
import type { ApiDeps, ApiRequest, Routes } from './api.js'
import type { MessageItem, MessageStore } from './message-store.js'
import { errorResult, json, noContent, type Result } from './http.js'
import { decodeIndexCursor, encodeIndexCursor } from './index-cursor.js'
import { qParam } from './list-query.js'

const LIST_PATH = '/api/admin/messages'
const ITEM_PATH = /^\/api\/admin\/messages\/([^/]+)$/

const notFound = (): Result => errorResult(404, 'not_found')
const methodNotAllowed = (): Result => errorResult(405, 'method_not_allowed')
const invalidRequest = (): Result => errorResult(400, 'invalid_request')
const patchBody = z.strictObject({ read: z.boolean() })

function view(message: MessageItem): MessageView {
  return {
    id: message.id,
    receivedAt: message.receivedAt,
    topic: message.topic,
    name: message.name,
    email: message.email,
    message: message.message,
    ...(message.shortLink === undefined ? {} : { shortLink: message.shortLink }),
    ...(message.score === undefined ? {} : { score: message.score }),
    read: message.read,
    expiresAt: new Date(message.expiresAt).toISOString(),
  }
}

export function createMessageRoutes(deps: ApiDeps): Routes {
  async function list(query: ApiRequest['query'], store: MessageStore): Promise<Result> {
    let topic: ContactTopic | undefined
    if (query.topic !== undefined) {
      topic = CONTACT_TOPICS.find((candidate) => candidate === query.topic)
      if (topic === undefined) return invalidRequest()
    }
    let startKey
    if (query.cursor) {
      startKey = decodeIndexCursor(query.cursor)
      if (!startKey || startKey.gsi1pk !== MESSAGES_INDEX_PK) return invalidRequest()
    }
    const now = deps.now()
    const options: { topic?: ContactTopic; q?: string; now: number } = { now }
    if (topic !== undefined) options.topic = topic
    if (query.q !== undefined) {
      const q = qParam.safeParse(query.q)
      if (!q.success) return invalidRequest()
      options.q = q.data
    }
    const [page, unread] = await Promise.all([
      store.list(startKey, options),
      startKey ? undefined : store.countUnread(now),
    ])
    return json(200, {
      items: page.messages.map(view),
      nextCursor: page.nextKey ? encodeIndexCursor(page.nextKey) : null,
      ...(unread === undefined ? {} : { counts: { unread } }),
    })
  }

  async function item(req: ApiRequest, id: string, store: MessageStore): Promise<Result> {
    if (!z.uuid().safeParse(id).success) return notFound()
    const now = deps.now()
    switch (req.method) {
      case 'GET': {
        const message = await store.get(id, now)
        return message ? json(200, { message: view(message) }) : notFound()
      }
      case 'PATCH': {
        const parsed = patchBody.safeParse(req.body)
        if (!parsed.success) return invalidRequest()
        if (!(await store.setRead(id, parsed.data.read, now))) return notFound()
        const message = await store.get(id, now)
        return message ? json(200, { message: view(message) }) : notFound()
      }
      case 'DELETE':
        await store.remove(id)
        return noContent()
      default:
        return methodNotAllowed()
    }
  }

  return async (req) => {
    const match = ITEM_PATH.exec(req.path)
    if (req.path !== LIST_PATH && !match) return undefined
    if (match) return item(req, match[1] ?? '', deps.messages)
    return req.method === 'GET' ? list(req.query, deps.messages) : methodNotAllowed()
  }
}
