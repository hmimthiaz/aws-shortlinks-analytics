import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { z } from 'zod'
import type { Recaptcha } from '../../src/check/recaptcha.js'
import { contactNotice } from '../../src/mail/templates.js'
import {
  CONTACT_TOPIC_LABELS,
  CONTACT_TOPICS,
  type ContactTopic,
} from '../../src/shared/contact.js'
import { errorName } from '../../src/shared/error-name.js'
import { codeFromPath } from '../../src/shared/link-code.js'
import type { Mailer } from '../../src/shared/mailer.js'
import type { RuntimeSettings } from '../../src/shared/settings.js'
import type { ContactStore } from './contact-store.js'
import { errorResult, json, readJsonBody, type Result } from './http.js'

export const CONTACT_PATH = '/api/contact'
export const CONTACT_MAX_BODY_BYTES = 16_384

const TOPIC_ERROR = 'Choose a topic.'
const NAME_ERROR = 'Enter your name (up to 100 characters).'
const EMAIL_ERROR = 'Enter a valid email address.'
const MESSAGE_ERROR = 'Write at least 10 characters (up to 2,000).'

const envelopeSchema = z.object({
  submissionId: z.uuid(),
  token: z.string().min(1).max(4000),
  hp_note: z.string().max(200).optional(),
})

const fieldsSchema = z.object({
  topic: z.enum(CONTACT_TOPICS, { error: TOPIC_ERROR }),
  name: z.string({ error: NAME_ERROR }).trim().min(1, NAME_ERROR).max(100, NAME_ERROR),
  email: z.email({ error: EMAIL_ERROR }).max(254, EMAIL_ERROR),
  message: z
    .string({ error: MESSAGE_ERROR })
    .trim()
    .min(10, MESSAGE_ERROR)
    .max(2000, MESSAGE_ERROR),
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
    if (raw.topic === 'invite' && !settings.invitesEnabled) fields.topic = TOPIC_ERROR
    let shortLink: string | undefined
    if (raw.topic === 'harm') {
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
    if (!settings.contactForm) return errorResult(404, 'not_found')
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
