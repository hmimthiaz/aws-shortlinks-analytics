import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { z } from 'zod'
import { errorName } from '../shared/error-name.js'

export type WebRiskResult = { ok: true; threats: string[] } | { ok: false }
export interface WebRisk {
  lookup(url: string): Promise<WebRiskResult>
}
export type FetchFn = (input: string, init: { signal: AbortSignal }) => Promise<Response>

const ENDPOINT = 'https://webrisk.googleapis.com/v1/uris:search'
const THREAT_TYPES = ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE']

const hitSchema = z.object({ threat: z.object({ threatTypes: z.array(z.string()).min(1) }) })

function isEmptyObject(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    !Array.isArray(body) &&
    Object.keys(body).length === 0
  )
}

export function createWebRisk(deps: {
  apiKey: () => Promise<string>
  timeoutMs: number
  fetchFn?: FetchFn
}): WebRisk {
  const fetchFn: FetchFn = deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init))

  async function lookup(url: string): Promise<WebRiskResult> {
    try {
      const key = await deps.apiKey()
      const query = [
        ...THREAT_TYPES.map((type) => `threatTypes=${type}`),
        `uri=${encodeURIComponent(url)}`,
        `key=${encodeURIComponent(key)}`,
      ].join('&')
      const response = await fetchFn(`${ENDPOINT}?${query}`, {
        signal: AbortSignal.timeout(deps.timeoutMs),
      })
      if (response.status !== 200) {
        console.error('Web Risk lookup failed', { status: response.status })
        return { ok: false }
      }
      const body: unknown = await response.json()
      if (isEmptyObject(body)) return { ok: true, threats: [] }
      const hit = hitSchema.safeParse(body)
      if (hit.success) return { ok: true, threats: hit.data.threat.threatTypes }
      console.error('Web Risk lookup failed', { status: response.status })
      return { ok: false }
    } catch (error) {
      console.error('Web Risk lookup failed', { error: errorName(error) })
      return { ok: false }
    }
  }

  return { lookup }
}

export type SecretSend = (command: GetSecretValueCommand) => Promise<{ SecretString?: string }>

const secretSchema = z.strictObject({ apiKey: z.string().min(1).max(200) })

export function secretApiKey(
  secretId: string,
  timeoutMs: number,
  send?: SecretSend,
): () => Promise<string> {
  const sendFn: SecretSend =
    send ??
    ((command) =>
      new SecretsManagerClient({ requestHandler: { requestTimeout: timeoutMs } }).send(command))
  let cached: Promise<string> | undefined

  async function load(): Promise<string> {
    try {
      const output = await sendFn(new GetSecretValueCommand({ SecretId: secretId }))
      if (output.SecretString === undefined) throw new Error('missing')
      return secretSchema.parse(JSON.parse(output.SecretString)).apiKey
    } catch {
      throw new Error('Web Risk key unavailable')
    }
  }

  return () => {
    if (cached === undefined) {
      cached = load().catch((error: unknown) => {
        cached = undefined
        throw error
      })
    }
    return cached
  }
}
