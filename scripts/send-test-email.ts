import { pathToFileURL } from 'node:url'
import { SESv2Client } from '@aws-sdk/client-sesv2'
import { z } from 'zod'
import { loadConfig } from '../config/load.js'
import { siteHosts, siteNames } from '../lib/naming.js'
import { inviteMessage, welcomeMessage } from '../src/mail/templates.js'
import { sesMailer, type SesSend } from '../src/mail/ses-mailer.js'
import type { Mailer } from '../src/shared/mailer.js'
import { settingsFromConfig, type RuntimeSettings } from '../src/shared/settings.js'
import { checkAccount } from './aws-account.js'

// Sends the real invite and "You're in" emails to one inbox so the owner can check them in
// Gmail, Apple Mail and Outlook. Run it by hand; it sends real mail through SES.

const USAGE = 'Usage: pnpm mail:test [address]'
const SIMULATOR = 'success@simulator.amazonses.com'

// Not a real invite token: it matches no stored invite, so the link cannot accept anything.
export const FAKE_INVITE_TOKEN = 'x'.repeat(43)

export async function sendTestEmails(
  to: string,
  settings: RuntimeSettings,
  mailer: Mailer,
  now: number,
): Promise<void> {
  if (!settings.emailsEnabled) {
    throw new Error('emailsEnabled is false in the deploy config, so SES would not send anything.')
  }
  await mailer.send(
    inviteMessage(
      {
        to,
        inviterEmail: `admin@${settings.domain}`,
        inviterName: 'Sample Inviter',
        byAdmin: true,
        link: `${settings.appOrigin}/#/invite/${FAKE_INVITE_TOKEN}`,
      },
      settings,
      now,
    ),
  )
  await mailer.send(welcomeMessage({ to }, settings, now))
}

export function recipient(args: string[]): string {
  if (args.length > 1) throw new Error(USAGE)
  const to = args[0] ?? SIMULATOR
  if (!z.email().safeParse(to).success) throw new Error(`${to} is not an email address. ${USAGE}`)
  return to
}

async function main(): Promise<void> {
  const to = recipient(process.argv.slice(2))
  const config = loadConfig()
  await checkAccount(config.awsProfile, config.expectedAccountId)
  const settings = settingsFromConfig(config, siteHosts(config.domain, config.subdomains))
  const client = new SESv2Client({
    region: config.region,
    ...(config.awsProfile ? { profile: config.awsProfile } : {}),
  })
  const send: SesSend = async (command) => await client.send(command)
  const mailer = sesMailer(
    {
      mailFrom: settings.mailFrom,
      fromName: settings.domain,
      configurationSetName: siteNames(config.stackSlug).mailConfigSet,
      emailsEnabled: settings.emailsEnabled,
    },
    send,
  )
  await sendTestEmails(to, settings, mailer, Date.now())
  console.log(`Sent the invite and welcome emails to ${to}.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
