import { z } from 'zod'
import { errorName } from '../shared/error-name.js'

export type Assessment =
  { ok: true; score: number } | { ok: false; reason: 'rejected' | 'unavailable' }
export interface Recaptcha {
  assess(token: string): Promise<Assessment>
}
export type PostFn = (
  input: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<Response>

const ACTION = 'contact'
const DEFAULT_TIMEOUT_MS = 3000

const responseSchema = z.object({
  tokenProperties: z.object({
    valid: z.boolean(),
    action: z.string().optional(),
    hostname: z.string().optional(),
    invalidReason: z.string().optional(),
  }),
  riskAnalysis: z.object({ score: z.number().optional() }).optional(),
})

export function createRecaptcha(deps: {
  projectId: string
  siteKey: string
  minScore: number
  hostname: string
  apiKey: () => Promise<string>
  timeoutMs?: number
  fetchFn?: PostFn
}): Recaptcha {
  const fetchFn: PostFn = deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS

  async function assess(token: string): Promise<Assessment> {
    try {
      const key = await deps.apiKey()
      const url = `https://recaptchaenterprise.googleapis.com/v1/projects/${encodeURIComponent(deps.projectId)}/assessments?key=${encodeURIComponent(key)}`
      const response = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          event: { token, siteKey: deps.siteKey, expectedAction: ACTION },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (response.status !== 200) {
        console.error('reCAPTCHA assessment failed', { status: response.status })
        return { ok: false, reason: 'unavailable' }
      }
      const parsed = responseSchema.safeParse(await response.json())
      if (!parsed.success) {
        console.error('reCAPTCHA assessment failed', { status: response.status })
        return { ok: false, reason: 'unavailable' }
      }
      const { tokenProperties, riskAnalysis } = parsed.data
      const score = riskAnalysis?.score
      if (
        !tokenProperties.valid ||
        tokenProperties.action !== ACTION ||
        tokenProperties.hostname !== deps.hostname ||
        score === undefined ||
        score < deps.minScore
      ) {
        return { ok: false, reason: 'rejected' }
      }
      return { ok: true, score }
    } catch (error) {
      console.error('reCAPTCHA assessment failed', { error: errorName(error) })
      return { ok: false, reason: 'unavailable' }
    }
  }

  return { assess }
}
