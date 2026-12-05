import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { z } from 'zod'
import type { Recaptcha } from '../../src/check/recaptcha.js'
import { contactNotice } from '../../src/mail/templates.js'
import {
  CONTACT_ERRORS,
  CONTACT_LIMITS,
  CONTACT_TOPIC_LABELS,
  CONTACT_TOPICS,
  type ContactTopic,
  TOPICS_WITH_SHORT_LINK,
} from '../../src/shared/contact.js'
import { errorName } from '../../src/shared/error-name.js'
import { codeFromPath } from '../../src/shared/link-code.js'
import type { Mailer } from '../../src/shared/mailer.js'
import type { RuntimeSettings } from '../../src/shared/settings.js'
import type { ContactStore } from './contact-store.js'
import { errorResult, json, readJsonBody, type Result } from './http.js'

export const CONTACT_PATH = '/api/contact'
export const CONTACT_MAX_BODY_BYTES = 16_384

const envelopeSchema = z.object({
  submissionId: z.uuid(),
  token: z.string().min(1).max(4000),
  hp_note: z.string().max(200).optional(),
})

const linkTopics: ReadonlySet<string> = TOPICS_WITH_SHORT_LINK

const { nameMax, emailMax, messageMin, messageMax } = CONTACT_LIMITS

const fieldsSchema = z.object({
  topic: z.enum(CONTACT_TOPICS, { error: CONTACT_ERRORS.topic }),
  name: z
    .string({ error: CONTACT_ERRORS.name })
    .trim()
    .min(1, CONTACT_ERRORS.name)
    .max(nameMax, CONTACT_ERRORS.name),
  email: z.email({ error: CONTACT_ERRORS.email }).max(emailMax, CONTACT_ERRORS.email),
  message: z
    .string({ error: CONTACT_ERRORS.message })
    .trim()
    .min(messageMin, CONTACT_ERRORS.message)
    .max(messageMax, CONTACT_ERRORS.message),
})

const LINK_PREFIX = /^(?:https?:\/\/)?(?:www\.)?/i

interface ContactRouteDeps {
  settings: RuntimeSettings
  store: ContactStore
  recaptcha: Recaptcha
  mailer: Mailer
  now: () => number
}

interface ValidMessage {
  topic: ContactTopic
  name: string
  email: string
  message: string
  shortLink?: string
}

function normalizeShortLink(input: unknown, domain: string): string | null {
  if (typeof input !== 'string') return null
  const rest = input.trim().replace(LINK_PREFIX, '')
  const host = `${domain.toLowerCase()}/`
  if (!rest.toLowerCase().startsWith(host)) return null
  const code = codeFromPath(rest.slice(host.length - 1))
  return code === null ? null : `https://${domain}/${code}`
}

export function createContactRoute(
  deps: ContactRouteDeps,
): (event: APIGatewayProxyEventV2) => Promise<Result> {
  const { settings, store, recaptcha, mailer, now } = deps
  const origin = `https://${settings.domain}`
  const linkError = `Enter a short link on ${settings.domain}, like ${settings.domain}/k7f2qax.`

  const withCors = (result: Result): Result => ({
    ...result,
    headers: { ...result.headers, 'access-control-allow-origin': origin, vary: 'origin' },
  })

  const paused = (): Result =>
    json(503, {
      error: 'paused',
      message: 'Messages are paused, try again later.',
      contactEmail: settings.contactEmail,
    })

  function validate(
    raw: Record<string, unknown>,
  ): { ok: true; value: ValidMessage } | { ok: false; fields: Record<string, string> } {
    const fields: Record<string, string> = {}
    const parsed = fieldsSchema.safeParse(raw)
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = String(issue.path[0])
        fields[field] ??= issue.message
      }
    }
    if (raw.topic === 'invite' && !settings.invitesEnabled) fields.topic = CONTACT_ERRORS.topic
    let shortLink: string | undefined
    if (typeof raw.topic === 'string' && linkTopics.has(raw.topic)) {
      shortLink = normalizeShortLink(raw.shortLink, settings.domain) ?? undefined
      if (shortLink === undefined) fields.shortLink = linkError
    }
    if (!parsed.success || Object.keys(fields).length > 0) return { ok: false, fields }
    return {
      ok: true,
      value: { ...parsed.data, ...(shortLink === undefined ? {} : { shortLink }) },
    }
  }

  async function sendNotice(value: ValidMessage): Promise<void> {
    const notice = contactNotice(
      { ...value, topicLabel: CONTACT_TOPIC_LABELS[value.topic] },
      settings,
    )
    try {
      await mailer.send(notice)
    } catch (error) {
      console.error('Contact notice failed', { error: errorName(error) })
    }
  }

  async function post(event: APIGatewayProxyEventV2): Promise<Result> {
    const body = readJsonBody(event, CONTACT_MAX_BODY_BYTES)
    if (!body.ok || typeof body.value !== 'object' || body.value === null) {
      return errorResult(400, 'invalid_request')
    }
    const raw = body.value as Record<string, unknown>
    const envelope = envelopeSchema.safeParse(raw)
    if (!envelope.success) return errorResult(400, 'invalid_request')
    const checked = validate(raw)
    if (!checked.ok) return json(400, { error: 'invalid_fields', fields: checked.fields })
    if (envelope.data.hp_note) return json(200, { ok: true })

    const { submissionId, token } = envelope.data
    const claim = await store.claim(submissionId, now())
    if (claim === 'done') return json(200, { ok: true })
    if (claim === 'pending') return errorResult(409, 'in_progress')

    let stored = false
    try {
      if (!(await store.reserveAssessment(now()))) return paused()
      const assessment = await recaptcha.assess(token)
      if (!assessment.ok) {
        return assessment.reason === 'rejected' ? errorResult(400, 'not_sent') : paused()
      }
      const outcome = await store.store(
        { id: submissionId, ...checked.value, score: assessment.score },
        now(),
      )
      if (outcome === 'cap') return paused()
      stored = true
      if (outcome === 'duplicate') await store.complete(submissionId, now())
      if (outcome === 'stored' && settings.emailsEnabled) await sendNotice(checked.value)
      return json(200, { ok: true })
    } finally {
      if (!stored) await store.release(submissionId)
    }
  }

  function route(event: APIGatewayProxyEventV2): Result | Promise<Result> {
    if (event.headers?.origin !== origin) return errorResult(403, 'origin_not_allowed')
    const method = event.requestContext.http.method
    if (method === 'OPTIONS') {
      return {
        statusCode: 204,
        headers: {
          'access-control-allow-methods': 'POST, OPTIONS',
          'access-control-allow-headers': 'content-type, x-amz-content-sha256',
          'access-control-max-age': '600',
          'cache-control': 'no-store',
        },
      }
    }
    if (method !== 'POST') return errorResult(405, 'method_not_allowed')
    return post(event)
  }

  return async (event) => withCors(await route(event))
}
