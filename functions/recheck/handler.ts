import { z } from 'zod'
import { liveLinkChecker } from '../../src/check/live-checker.js'
import { mailNotify } from '../../src/mail/mail-notify.js'
import { liveSesSend, sesMailer } from '../../src/mail/ses-mailer.js'
import { parseSettings } from '../../src/shared/settings.js'
import { liveDocSend } from '../app/dynamo.js'
import { runRecheck, type RecheckDeps, type RecheckResult } from './run.js'

interface RecheckContext {
  getRemainingTimeInMillis(): number
}

type RecheckHandler = (event: unknown, context: RecheckContext) => Promise<RecheckResult>

const recheckInput = z.union([z.strictObject({}), z.strictObject({ mode: z.literal('all') })])

export function createRecheckHandler(deps: () => Omit<RecheckDeps, 'remainingMs'>): RecheckHandler {
  return async (event, context) => {
    const parsed = recheckInput.safeParse(event)
    if (!parsed.success) throw new Error('Invalid re-check input')
    const mode = 'mode' in parsed.data ? parsed.data.mode : 'nightly'
    const result = await runRecheck(
      { ...deps(), remainingMs: () => context.getRemainingTimeInMillis() },
      mode,
    )
    console.log('Re-check finished', result)
    return result
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

let live: Omit<RecheckDeps, 'remainingMs'> | undefined

function liveDeps(): Omit<RecheckDeps, 'remainingMs'> {
  if (live) return live
  const send = liveDocSend()
  const tableName = requireEnv('TABLE_NAME')
  const settings = parseSettings(requireEnv('SETTINGS'))
  const mailer = sesMailer(
    {
      mailFrom: settings.mailFrom,
      fromName: settings.domain,
      configurationSetName: requireEnv('MAIL_CONFIG_SET'),
      emailsEnabled: settings.emailsEnabled,
    },
    liveSesSend(),
  )
  const notify = mailNotify(mailer, requireEnv('ALERT_EMAIL'), settings.domain)
  live = {
    tableName,
    send,
    settings,
    check: liveLinkChecker({
      settings,
      tableName,
      send,
      fetcherFunction: requireEnv('FETCHER_FUNCTION'),
      webRiskSecret: requireEnv('WEB_RISK_SECRET'),
      notify,
    }),
    now: () => Date.now(),
    notify,
  }
  return live
}

export const handler: RecheckHandler = createRecheckHandler(liveDeps)
