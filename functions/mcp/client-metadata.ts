import { promises as dnsPromises } from 'node:dns'
import https from 'node:https'
import { z } from 'zod'
import { hashSecret } from '../../src/shared/mcp-oauth.js'
import { pinnedLookup } from '../fetcher/follow.js'
import { isPublicAddress } from '../fetcher/ip-policy.js'
import { cleanClientName, redirectUriAllowed } from './clients.js'
import type { ClientDoc, McpStore } from './mcp-store.js'

type FailReason =
  'bad_url' | 'refused' | 'not_public' | 'unreachable' | 'bad_status' | 'too_large' | 'bad_document'

export type ClientDocResult = { ok: true; doc: ClientDoc } | { ok: false; reason: FailReason }

export interface MetadataDeps {
  store: Pick<McpStore, 'getClientDoc' | 'putClientDoc'>
  now: () => number
  resolve: (host: string) => Promise<{ address: string; family: 4 | 6 }[]>
  request: (
    url: URL,
    address: string,
    family: 4 | 6,
    signal: AbortSignal,
  ) => Promise<{ status: number; body: string } | 'too_large'>
}

export const MAX_CLIENT_ID_LENGTH = 512
const MAX_BODY_BYTES = 10_240
const TIMEOUT_MS = 2000

const documentSchema = z.object({
  client_id: z.string(),
  client_name: z.string().min(1).max(200),
  redirect_uris: z.array(z.string().refine(redirectUriAllowed)).min(1).max(10),
  token_endpoint_auth_method: z.literal('none').optional(),
})

const fail = (reason: FailReason): ClientDocResult => ({ ok: false, reason })

function parseClientUrl(clientId: string): URL | undefined {
  const printableAscii = /^[!-~]+$/.test(clientId)
  if (clientId.length > MAX_CLIENT_ID_LENGTH || !printableAscii || clientId.includes('#')) {
    return undefined
  }
  let url: URL
  try {
    url = new URL(clientId)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:') return undefined
  if (url.port !== '' && url.port !== '443') return undefined
  if (url.pathname === '/' || url.username || url.password || url.hash) return undefined
  return url
}

function parseDocument(body: string, clientId: string, host: string): ClientDoc | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(body)
  } catch {
    return undefined
  }
  const parsed = documentSchema.safeParse(raw)
  if (!parsed.success || parsed.data.client_id !== clientId) return undefined
  return {
    clientId,
    clientName: cleanClientName(parsed.data.client_name, host),
    redirectUris: parsed.data.redirect_uris,
  }
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('timed out')), { once: true })
    work.then(resolve, reject)
  })
}

async function download(
  deps: MetadataDeps,
  url: URL,
  host: string,
): Promise<{ status: number; body: string } | FailReason> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const answers = await untilAborted(deps.resolve(host), controller.signal)
    if (answers.some((a) => !isPublicAddress(a.address))) return 'not_public'
    const target = answers[0]
    if (!target) return 'unreachable'
    return await deps.request(url, target.address, target.family, controller.signal)
  } catch {
    return 'unreachable'
  } finally {
    clearTimeout(timer)
  }
}

/** beforeFetch runs only on a cache miss, before any outbound lookup; false stops the fetch. */
export type ClientDocFetcher = (
  clientId: string,
  beforeFetch: () => Promise<boolean>,
) => Promise<ClientDocResult>

export function createClientMetadataFetcher(deps: MetadataDeps): ClientDocFetcher {
  return async (clientId, beforeFetch) => {
    const url = parseClientUrl(clientId)
    if (!url) return fail('bad_url')

    const hash = hashSecret(clientId)
    const now = deps.now()
    const cached = await deps.store.getClientDoc(hash, now)
    if (cached) return { ok: true, doc: cached }
    if (!(await beforeFetch())) return fail('refused')

    const host = url.hostname.replace(/^\[(.*)\]$/, '$1')
    const response = await download(deps, url, host)
    if (typeof response === 'string') return fail(response)
    if (response.status !== 200) return fail('bad_status')

    const doc = parseDocument(response.body, clientId, host)
    if (!doc) return fail('bad_document')
    await deps.store.putClientDoc(hash, doc, now)
    return { ok: true, doc }
  }
}

async function liveResolve(host: string): Promise<{ address: string; family: 4 | 6 }[]> {
  const answers = await dnsPromises.lookup(host, { all: true, verbatim: true })
  return answers.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }))
}

function liveRequest(
  url: URL,
  address: string,
  family: 4 | 6,
  signal: AbortSignal,
): Promise<{ status: number; body: string } | 'too_large'> {
  return new Promise((resolve, reject) => {
    const req = https.request({
      protocol: 'https:',
      hostname: url.hostname.replace(/^\[(.*)\]$/, '$1'),
      port: url.port || undefined,
      path: url.pathname + url.search,
      method: 'GET',
      headers: { accept: 'application/json' },
      agent: false,
      lookup: pinnedLookup(address, family),
      signal,
    })
    req.on('response', (res) => {
      const status = res.statusCode ?? 0
      if (status !== 200) {
        resolve({ status, body: '' })
        req.destroy()
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          resolve('too_large')
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => resolve({ status, body: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}

export function liveMetadataDeps(store: MetadataDeps['store']): MetadataDeps {
  return { store, now: Date.now, resolve: liveResolve, request: liveRequest }
}
