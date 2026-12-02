import { z } from 'zod'

// Intl.supportedValuesOf omits valid names (Asia/Kolkata, Europe/Kyiv) and DateTimeFormat accepts
// offsets (+04:00), so require the IANA shape and let the engine confirm the name.
const isTimeZone = (tz: string): boolean => {
  if (tz !== 'UTC' && !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(tz)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

const label = z
  .string()
  .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/, 'must be one lowercase DNS label such as admin')
  .refine((v) => v !== 'www', 'must not be www')

export const deployConfigSchema = z.strictObject({
  awsProfile: z.string(),
  expectedAccountId: z.string().regex(/^\d{12}$/, 'must be a 12-digit AWS account ID'),
  region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d+$/, 'must be an AWS region such as eu-west-1'),
  domain: z
    .string()
    .regex(
      /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
      'must be a lowercase domain such as example.com',
    ),
  hostedZoneId: z
    .string()
    .regex(/^Z[A-Z0-9]{1,31}$/, 'must be a Route 53 hosted zone ID such as Z0123456789EXAMPLE'),
  adminEmail: z.email(),
  alertEmail: z
    .email()
    .nullable()
    .optional()
    .transform((v) => v ?? undefined),
  contactEmail: z.email(),
  operatorName: z.string().trim().min(1).max(100),
  googleAnalyticsId: z
    .string()
    .regex(/^G-[A-Z0-9]{4,20}$/, 'must be a GA4 measurement ID such as G-ABC123XYZ')
    .nullable()
    .optional()
    .transform((v) => v ?? undefined),
  timeZone: z.string().refine(isTimeZone, 'must be an IANA time zone such as Asia/Dubai'),
  adminGoogleSub: z
    .string()
    .regex(
      /^\d{1,255}$/,
      'must be your Google account ID (digits only, shown on the admin page after the first sign-in)',
    )
    .nullable()
    .optional()
    .transform((v) => v ?? undefined),
  subdomains: z
    .strictObject({ admin: label.default('admin'), auth: label.default('auth') })
    .refine((s) => s.admin !== s.auth, { message: 'admin and auth must differ' })
    .default({ admin: 'admin', auth: 'auth' }),
  limits: z.strictObject({
    linksPerUserPerDay: z.int().min(1).max(1000).default(20),
    redirectReservedConcurrency: z.int().min(1).nullable().default(null),
    monthlyBudgetUsd: z.number().positive().default(30),
    wafRateLimitPer5Min: z.int().min(10).max(2_000_000_000).default(2000),
  }),
})

export type DeployConfig = z.infer<typeof deployConfigSchema>

export function alertEmail(config: DeployConfig): string {
  return config.alertEmail ?? config.adminEmail
}
