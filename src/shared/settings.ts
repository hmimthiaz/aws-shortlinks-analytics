import { z } from 'zod'
import {
  limitsSchema,
  mcpCallsPerDay,
  mcpPublic,
  type DeployConfig,
  type Limits,
} from '../../config/schema.js'

export interface RuntimeSettings {
  domain: string
  timeZone: string
  contactEmail: string
  appOrigin: string
  mailFrom: string
  invitesEnabled: boolean
  emailsEnabled: boolean
  limits: Limits
  recaptcha?: { projectId: string; siteKey: string; minScore: number; publishForm: boolean }
  mcp?: { host: string; callsPerDay: number; paused: boolean; published: boolean }
}

interface ContactSwitch {
  recaptcha?: { publishForm: boolean }
}

type WithRecaptcha<T extends ContactSwitch> = T & { recaptcha: NonNullable<T['recaptcha']> }

/** The contact API runs whenever reCAPTCHA is configured. */
export function contactApiEnabled<T extends ContactSwitch>(source: T): source is WithRecaptcha<T> {
  return source.recaptcha !== undefined
}

/** The site shows the form only when `publishForm` is on, so the API can ship first. */
export function contactFormPublished<T extends ContactSwitch>(
  source: T,
): source is WithRecaptcha<T> {
  return source.recaptcha?.publishForm === true
}

const settingsSchema = z.strictObject({
  domain: z.string().min(1),
  timeZone: z.string().min(1),
  contactEmail: z.email(),
  appOrigin: z.string().startsWith('https://'),
  mailFrom: z.email(),
  invitesEnabled: z.boolean(),
  emailsEnabled: z.boolean(),
  limits: limitsSchema,
  recaptcha: z
    .strictObject({
      projectId: z.string().min(1),
      siteKey: z.string().min(1),
      minScore: z.number().min(0.1).max(0.9),
      publishForm: z.boolean(),
    })
    .optional(),
  mcp: z
    .strictObject({
      host: z.string().min(1),
      callsPerDay: z.int().min(1),
      paused: z.boolean(),
      published: z.boolean(),
    })
    .optional(),
})

export function settingsFromConfig(config: DeployConfig, hosts: { app: string }): RuntimeSettings {
  const settings: RuntimeSettings = {
    domain: config.domain,
    timeZone: config.timeZone,
    contactEmail: config.contactEmail,
    appOrigin: `https://${hosts.app}`,
    mailFrom: `no-reply@${config.mailSubdomain}.${config.domain}`,
    invitesEnabled: config.invitesEnabled,
    emailsEnabled: config.emailsEnabled,
    limits: config.limits,
  }
  const recaptcha = config.recaptcha
  if (recaptcha) {
    settings.recaptcha = {
      projectId: recaptcha.projectId,
      siteKey: recaptcha.siteKey,
      minScore: recaptcha.minScore,
      publishForm: recaptcha.publishForm,
    }
  }
  if (config.mcpEnabled) {
    settings.mcp = {
      host: `${config.subdomains.mcp}.${config.domain}`,
      callsPerDay: mcpCallsPerDay(config),
      paused: config.mcpPaused,
      published: mcpPublic(config),
    }
  }
  return settings
}

export function parseSettings(text: string): RuntimeSettings {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('Invalid SETTINGS: not JSON')
  }
  const result = settingsSchema.safeParse(raw)
  if (!result.success) {
    throw new Error(
      'Invalid SETTINGS: ' +
        result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    )
  }
  return result.data
}
