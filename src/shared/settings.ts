import { z } from 'zod'
import { limitsSchema, type DeployConfig, type Limits } from '../../config/schema.js'

export interface RuntimeSettings {
  domain: string
  timeZone: string
  contactEmail: string
  appOrigin: string
  mailFrom: string
  invitesEnabled: boolean
  emailsEnabled: boolean
  limits: Limits
  contactForm?: { projectId: string; siteKey: string; minScore: number; publishForm: boolean }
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
  contactForm: z
    .strictObject({
      projectId: z.string().min(1),
      siteKey: z.string().min(1),
      minScore: z.number().min(0.1).max(0.9),
      publishForm: z.boolean(),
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
    settings.contactForm = {
      projectId: recaptcha.projectId,
      siteKey: recaptcha.siteKey,
      minScore: recaptcha.minScore,
      publishForm: recaptcha.publishForm,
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
