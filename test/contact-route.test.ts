import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { ContactStore, NewMessage } from '../functions/app/contact-store.js'
import {
  CONTACT_MAX_BODY_BYTES,
  CONTACT_PATH,
  createContactRoute,
} from '../functions/app/contact-route.js'
import { readJsonBody } from '../functions/app/http.js'
import type { Assessment, Recaptcha } from '../src/check/recaptcha.js'
import { CONTACT_ERRORS, CONTACT_LIMITS } from '../src/shared/contact.js'
import type { MailMessage, Mailer } from '../src/shared/mailer.js'
import { settingsFromConfig, type RuntimeSettings } from '../src/shared/settings.js'
import { disabledMailer } from './helpers/mailer.js'

const NOW = Date.parse('2026-12-04T10:00:00.000Z')
const ORIGIN = 'https://example.com'
const ID = '3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b'
const config = loadConfig('test/fixtures/deploy.json')
const baseSettings: RuntimeSettings = {
  ...settingsFromConfig(config, { app: `app.${config.domain}` }),
  invitesEnabled: true,
  emailsEnabled: true,
  recaptcha: { projectId: 'p', siteKey: 'k', minScore: 0.5, publishForm: true },
}

type Claim = 'new' | 'pending' | 'done'
type StoreOutcome = 'stored' | 'duplicate' | 'cap'

function fakeStore(opts: { claim?: Claim; budget?: boolean; outcome?: StoreOutcome | Error } = {}) {
  const calls: string[] = []
  const stored: NewMessage[] = []
  const store: ContactStore = {
    claim: (id) => {
      calls.push(`claim:${id}`)
      return Promise.resolve(opts.claim ?? 'new')
    },
    release: (id) => {
      calls.push(`release:${id}`)
      return Promise.resolve()
    },
    complete: (id) => {
      calls.push(`complete:${id}`)
      return Promise.resolve()
    },
    reserveAssessment: () => {
      calls.push('reserve')
      return Promise.resolve(opts.budget ?? true)
    },
    store: (message) => {
      calls.push('store')
      stored.push(message)
      const outcome = opts.outcome ?? 'stored'
      return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome)
    },
  }
  return { store, calls, stored }
}

function fakeRecaptcha(result: Assessment = { ok: true, score: 0.9 }) {
  const tokens: string[] = []
  const recaptcha: Recaptcha = {
    assess: (token) => {
      tokens.push(token)
      return Promise.resolve(result)
    },
  }
  return { recaptcha, tokens }
}

function fakeMailer(failures = 0) {
  const sent: MailMessage[] = []
  let left = failures
  const mailer: Mailer = {
    send: (message) => {
      sent.push(message)
      if (left > 0) {
        left -= 1
        return Promise.reject(new Error('boom'))
      }
      return Promise.resolve()
    },
  }
  return { mailer, sent }
}

function setup(
  opts: {
    settings?: Partial<RuntimeSettings>
    claim?: Claim
    budget?: boolean
    outcome?: StoreOutcome | Error
    assessment?: Assessment
    mailFailures?: number
  } = {},
) {
  const s = fakeStore(opts)
  const r = fakeRecaptcha(opts.assessment)
  const m = fakeMailer(opts.mailFailures)
  const route = createContactRoute({
    settings: { ...baseSettings, ...opts.settings },
    store: s.store,
    recaptcha: r.recaptcha,
    mailer: m.mailer,
    now: () => NOW,
  })
  return { route, ...s, ...r, ...m }
}

function event(
  opts: { method?: string; origin?: string | null; body?: unknown; raw?: string } = {},
): APIGatewayProxyEventV2 {
  const origin = opts.origin === undefined ? ORIGIN : opts.origin
  return {
    rawPath: CONTACT_PATH,
    headers: origin === null ? {} : { origin },
    requestContext: { http: { method: opts.method ?? 'POST' } },
    body: opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2
}

const valid = {
  submissionId: ID,
  token: 'tok',
  topic: 'question',
  name: 'Ada',
  email: 'ada@x.test',
  message: 'Hello there, a question.',
}

const bodyOf = (result: { body?: string }): unknown => JSON.parse(result.body ?? 'null')

afterEach(() => {
  vi.restoreAllMocks()
})

describe('contact route: CORS', () => {
  it('adds the apex CORS headers and never allows credentials', async () => {
    const { route } = setup()
    const result = await route(event({ body: valid }))
    expect(result.statusCode).toBe(200)
    expect(result.headers?.['access-control-allow-origin']).toBe(ORIGIN)
    expect(result.headers?.vary).toBe('origin')
    expect(result.headers).not.toHaveProperty('access-control-allow-credentials')
  })

  it.each(['https://www.example.com', 'https://evil.com', null])(
    'refuses origin %s with 403',
    async (origin) => {
      const { route, calls } = setup()
      const result = await route(event({ origin, body: valid }))
      expect(result.statusCode).toBe(403)
      expect(bodyOf(result)).toEqual({ error: 'origin_not_allowed' })
      expect(result.headers?.['access-control-allow-origin']).toBe(ORIGIN)
      expect(calls).toEqual([])
    },
  )

  it('answers OPTIONS with 204 and the preflight headers', async () => {
    const { route } = setup()
    const result = await route(event({ method: 'OPTIONS' }))
    expect(result.statusCode).toBe(204)
    expect(result.headers).toMatchObject({
      'access-control-allow-origin': ORIGIN,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type, x-amz-content-sha256',
      'access-control-max-age': '600',
      'cache-control': 'no-store',
      vary: 'origin',
    })
  })

  it('answers other methods with 405', async () => {
    const { route } = setup()
    const result = await route(event({ method: 'GET' }))
    expect(result.statusCode).toBe(405)
    expect(bodyOf(result)).toEqual({ error: 'method_not_allowed' })
  })
})

describe('contact route: request and field rules', () => {
  it.each([
    ['bad JSON', { raw: '{' }],
    ['no body', {}],
    ['an array body', { body: [] }],
    ['a non-UUID submissionId', { body: { ...valid, submissionId: 'abc' } }],
    ['an empty token', { body: { ...valid, token: '' } }],
    ['a token over 4000', { body: { ...valid, token: 'a'.repeat(4001) } }],
  ])('refuses %s with 400 invalid_request', async (_, opts) => {
    const { route, calls, tokens } = setup()
    const result = await route(event(opts))
    expect(result.statusCode).toBe(400)
    expect(bodyOf(result)).toEqual({ error: 'invalid_request' })
    expect(calls).toEqual([])
    expect(tokens).toEqual([])
  })

  it.each([
    ['topic', { topic: 'nope' }, 'Choose a topic.'],
    ['name', { name: '   ' }, 'Enter your name (up to 100 characters).'],
    ['name', { name: 'a'.repeat(101) }, 'Enter your name (up to 100 characters).'],
    ['email', { email: 'nope' }, 'Enter a valid email address.'],
    ['email', { email: `${'a'.repeat(250)}@x.test` }, 'Enter a valid email address.'],
    ['message', { message: '  short    ' }, 'Write at least 10 characters (up to 2,000).'],
    ['message', { message: 'a'.repeat(2001) }, 'Write at least 10 characters (up to 2,000).'],
  ])('reports a bad %s', async (field, change, message) => {
    const { route, calls } = setup()
    const result = await route(event({ body: { ...valid, ...change } }))
    expect(result.statusCode).toBe(400)
    expect(bodyOf(result)).toEqual({ error: 'invalid_fields', fields: { [field]: message } })
    expect(calls).toEqual([])
  })

  it('checks the shared limits and reports the shared messages', async () => {
    const atLimits = {
      name: 'a'.repeat(CONTACT_LIMITS.nameMax),
      message: 'a'.repeat(CONTACT_LIMITS.messageMin),
    }
    expect((await setup().route(event({ body: { ...valid, ...atLimits } }))).statusCode).toBe(200)
    const over = {
      topic: 'nope',
      name: 'a'.repeat(CONTACT_LIMITS.nameMax + 1),
      email: 'nope',
      message: 'a'.repeat(CONTACT_LIMITS.messageMax + 1),
    }
    const result = await setup().route(event({ body: { ...valid, ...over } }))
    expect(bodyOf(result)).toEqual({ error: 'invalid_fields', fields: CONTACT_ERRORS })
  })

  it('refuses invite when invites are off and accepts it when on', async () => {
    const off = setup({ settings: { invitesEnabled: false } })
    const refused = await off.route(event({ body: { ...valid, topic: 'invite' } }))
    expect(bodyOf(refused)).toEqual({
      error: 'invalid_fields',
      fields: { topic: 'Choose a topic.' },
    })
    const on = setup()
    expect((await on.route(event({ body: { ...valid, topic: 'invite' } }))).statusCode).toBe(200)
  })

  const linkError = 'Enter a short link on example.com, like example.com/k7f2qax.'

  it.each([
    undefined,
    'https://evil.com/k7f2qax',
    'example.com.evil.com/k7f2qax',
    'example.com/a/b',
  ])('refuses harm with short link %s', async (shortLink) => {
    const { route, calls } = setup()
    const result = await route(event({ body: { ...valid, topic: 'harm', shortLink } }))
    expect(bodyOf(result)).toEqual({ error: 'invalid_fields', fields: { shortLink: linkError } })
    expect(calls).toEqual([])
  })

  it('refuses the offensive or fake name topic without a short link', async () => {
    const { route, calls } = setup()
    const result = await route(event({ body: { ...valid, topic: 'misuse' } }))
    expect(bodyOf(result)).toEqual({ error: 'invalid_fields', fields: { shortLink: linkError } })
    expect(calls).toEqual([])
  })

  it('stores the offensive or fake name topic with its short link', async () => {
    const { route, stored } = setup()
    const result = await route(
      event({ body: { ...valid, topic: 'misuse', shortLink: 'example.com/k7f2qax' } }),
    )
    expect(result.statusCode).toBe(200)
    expect(stored[0]?.topic).toBe('misuse')
    expect(stored[0]?.shortLink).toBe('https://example.com/k7f2qax')
  })

  it.each([
    'example.com/K7F2QAX',
    'https://example.com/k7f2qax',
    'http://example.com/k7f2qax',
    'www.example.com/k7f2qax',
  ])('normalises %s', async (shortLink) => {
    const { route, stored } = setup()
    const result = await route(event({ body: { ...valid, topic: 'harm', shortLink } }))
    expect(result.statusCode).toBe(200)
    expect(stored[0]?.shortLink).toBe('https://example.com/k7f2qax')
  })

  it('ignores the short link for other topics and stores trimmed fields', async () => {
    const { route, stored } = setup()
    await route(
      event({
        body: { ...valid, name: '  Ada ', message: ' Hello there, friend. ', shortLink: 'x' },
      }),
    )
    expect(stored).toEqual([
      {
        id: ID,
        topic: 'question',
        name: 'Ada',
        email: 'ada@x.test',
        message: 'Hello there, friend.',
        score: 0.9,
      },
    ])
  })
})

describe('contact route: body cap', () => {
  it('parses a body over 8,192 bytes up to the contact cap', async () => {
    const body = { ...valid, message: '中'.repeat(2000), token: 't'.repeat(2500) }
    const raw = JSON.stringify(body)
    expect(Buffer.byteLength(raw)).toBeGreaterThan(8192)
    const { route } = setup()
    expect((await route(event({ raw }))).statusCode).toBe(200)
  })

  it('refuses 16,385 bytes with 400 invalid_request', async () => {
    const prefix = JSON.stringify({ ...valid, hp_note: '' }).slice(0, -1) + ',"pad":"'
    const raw = prefix + 'a'.repeat(CONTACT_MAX_BODY_BYTES + 1 - prefix.length - 2) + '"}'
    expect(Buffer.byteLength(raw)).toBe(16_385)
    const { route } = setup()
    const result = await route(event({ raw }))
    expect(result.statusCode).toBe(400)
    expect(bodyOf(result)).toEqual({ error: 'invalid_request' })
  })

  it('keeps 8,192 bytes for other routes', () => {
    const raw = JSON.stringify({ a: 'a'.repeat(8200) })
    expect(readJsonBody(event({ raw }))).toEqual({ ok: false })
  })
})

describe('contact route: honeypot and claims', () => {
  it('answers 200 to a filled honeypot without storing or assessing', async () => {
    const { route, calls, tokens, sent } = setup()
    const result = await route(event({ body: { ...valid, hp_note: 'spam' } }))
    expect(result.statusCode).toBe(200)
    expect(bodyOf(result)).toEqual({ ok: true })
    expect(calls).toEqual([])
    expect(tokens).toEqual([])
    expect(sent).toEqual([])
  })

  it('answers 200 to a done claim without assessing', async () => {
    const { route, calls, tokens } = setup({ claim: 'done' })
    const result = await route(event({ body: valid }))
    expect(result.statusCode).toBe(200)
    expect(bodyOf(result)).toEqual({ ok: true })
    expect(calls).toEqual([`claim:${ID}`])
    expect(tokens).toEqual([])
  })

  it('answers 409 in_progress to a pending claim without assessing', async () => {
    const { route, calls, tokens } = setup({ claim: 'pending' })
    const result = await route(event({ body: valid }))
    expect(result.statusCode).toBe(409)
    expect(bodyOf(result)).toEqual({ error: 'in_progress' })
    expect(calls).toEqual([`claim:${ID}`])
    expect(tokens).toEqual([])
  })
})

describe('contact route: assessment, storage and release', () => {
  const pausedBody = {
    error: 'paused',
    message: 'Messages are paused, try again later.',
    contactEmail: baseSettings.contactEmail,
  }

  it('answers 503 before Google when the budget is spent, and releases', async () => {
    const { route, calls, tokens } = setup({ budget: false })
    const result = await route(event({ body: valid }))
    expect(result.statusCode).toBe(503)
    expect(bodyOf(result)).toEqual(pausedBody)
    expect(tokens).toEqual([])
    expect(calls).toEqual([`claim:${ID}`, 'reserve', `release:${ID}`])
  })

  it('answers 503 when Google is unavailable, and releases', async () => {
    const { route, calls, tokens } = setup({ assessment: { ok: false, reason: 'unavailable' } })
    const result = await route(event({ body: valid }))
    expect(result.statusCode).toBe(503)
    expect(bodyOf(result)).toEqual(pausedBody)
    expect(tokens).toEqual(['tok'])
    expect(calls).toEqual([`claim:${ID}`, 'reserve', `release:${ID}`])
  })

  it('answers 400 not_sent to a low score, and releases', async () => {
    const { route, calls } = setup({ assessment: { ok: false, reason: 'rejected' } })
    const result = await route(event({ body: valid }))
    expect(result.statusCode).toBe(400)
    expect(bodyOf(result)).toEqual({ error: 'not_sent' })
    expect(calls).toEqual([`claim:${ID}`, 'reserve', `release:${ID}`])
  })

  it('answers 503 at the daily cap, and releases', async () => {
    const { route, calls, sent } = setup({ outcome: 'cap' })
    const result = await route(event({ body: valid }))
    expect(result.statusCode).toBe(503)
    expect(bodyOf(result)).toEqual(pausedBody)
    expect(calls).toEqual([`claim:${ID}`, 'reserve', 'store', `release:${ID}`])
    expect(sent).toEqual([])
  })

  it('releases when the store throws', async () => {
    const { route, calls } = setup({ outcome: new Error('dynamo down') })
    await expect(route(event({ body: valid }))).rejects.toThrow('dynamo down')
    expect(calls).toEqual([`claim:${ID}`, 'reserve', 'store', `release:${ID}`])
  })

  it('stores, does not release, and sends the notice with replyTo', async () => {
    const { route, calls, stored, sent } = setup()
    const result = await route(event({ body: valid }))
    expect(result.statusCode).toBe(200)
    expect(bodyOf(result)).toEqual({ ok: true })
    expect(calls).toEqual([`claim:${ID}`, 'reserve', 'store'])
    expect(stored[0]?.score).toBe(0.9)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      to: baseSettings.contactEmail,
      replyTo: 'ada@x.test',
      subject: 'New message: Question',
    })
  })

  it('answers 200 to a duplicate, marking the claim done without email or release', async () => {
    const { route, calls, sent } = setup({ outcome: 'duplicate' })
    const result = await route(event({ body: valid }))
    expect(result.statusCode).toBe(200)
    expect(calls).toEqual([`claim:${ID}`, 'reserve', 'store', `complete:${ID}`])
    expect(sent).toEqual([])
  })
})

describe('contact route: email', () => {
  it('sends nothing when emails are off', async () => {
    const { route, sent } = setup({ settings: { emailsEnabled: false } })
    expect((await route(event({ body: valid }))).statusCode).toBe(200)
    expect(sent).toEqual([])
  })

  it('sends the notice once and answers 200 when that send fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { route, calls, sent } = setup({ mailFailures: 1 })
    expect((await route(event({ body: valid }))).statusCode).toBe(200)
    expect(sent).toHaveLength(1)
    expect(calls).toEqual([`claim:${ID}`, 'reserve', 'store'])
    expect(log).toHaveBeenCalledWith('Contact notice failed', { error: 'Error' })
  })

  it('still answers 200 when the mailer keeps failing, logging only the error name', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const route = createContactRoute({
      settings: baseSettings,
      store: fakeStore().store,
      recaptcha: fakeRecaptcha().recaptcha,
      mailer: disabledMailer(),
      now: () => NOW,
    })
    const result = await route(event({ body: valid }))
    expect(result.statusCode).toBe(200)
    expect(log).toHaveBeenCalledWith('Contact notice failed', { error: 'Error' })
    expect(JSON.stringify(log.mock.calls)).not.toContain('ada@x.test')
  })
})
