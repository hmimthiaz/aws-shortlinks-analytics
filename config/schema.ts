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
  .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/, 'must be one lowercase DNS label such as app')
  .refine((v) => v !== 'www', 'must not be www')

const ranged = (min: number, max: number, value: number) => z.int().min(min).max(max).default(value)

export const limitsSchema = z
  .strictObject({
    linksPerUserPerDay: z.int().min(1).max(1000).default(20),
    redirectReservedConcurrency: z.int().min(1).nullable().default(null),
    monthlyBudgetUsd: z.number().positive().default(30),
    wafRateLimitPer5Min: z.int().min(10).max(2_000_000_000).default(2000),
    appWafRateLimitPer5Min: z.int().min(10).max(2_000_000_000).default(300),
    openInvitesPerMember: ranged(0, 50, 5),
    inviteExpiryDays: ranged(1, 30, 3),
    inviteMemoryDays: ranged(0, 365, 90),
    inviteEmailsPerDay: ranged(0, 10000, 500),
    pendingRequestDays: ranged(1, 90, 14),
    rejectionCooldownDays: ranged(0, 365, 30),
    requestReasonMaxChars: ranged(50, 2000, 500),
    strangerCleanupDays: ranged(1, 30, 7),
    deletedLinkRecoveryDays: ranged(1, 30, 7),
    deletedAccountRecoveryDays: ranged(1, 30, 7),
    editCooldownHours: ranged(0, 168, 24),
    recheckIntervalDays: ranged(1, 90, 7),
    recheckLookbackDays: ranged(1, 90, 7),
    recheckBatchSize: ranged(1, 500, 50),
    recheckConcurrency: ranged(1, 10, 2),
    recheckMaxLinksPerNight: ranged(1, 10000, 500),
    maxRedirectHops: ranged(0, 10, 5),
    fetchTimeoutMs: ranged(200, 5000, 2000),
    webRiskTimeoutMs: ranged(200, 5000, 2000),
    // The fetcher gets checkBudgetMs - 1000, which must stay positive.
    checkBudgetMs: ranged(2000, 20000, 8000),
    appFunctionTimeoutSeconds: ranged(5, 29, 15),
    fetcherFunctionTimeoutSeconds: ranged(2, 29, 10),
    responseMarginMs: ranged(500, 10000, 2000),
    blocklistCacheSeconds: ranged(0, 300, 60),
    requestDigestHourLocal: ranged(0, 23, 9),
    // false: once a day at requestDigestHourLocal; a number repeats it every that many hours.
    requestDigestEveryHours: z
      .union([z.literal(false), z.literal(2), z.literal(4), z.literal(6)])
      .default(false),
    cleanupHourLocal: ranged(0, 23, 3),
    contactMessageDays: ranged(7, 365, 90),
    contactMessagesPerDay: ranged(1, 1000, 50),
    contactAssessmentsPerDay: ranged(1, 10000, 200),
    contactRateLimitPer5Min: z.int().min(10).max(2_000_000_000).default(10),
    linkChecksPerDay: z.int().min(1).default(3000),
    recheckChecksPerDay: z.int().min(0).default(1000),
    linkChecksPerMemberPerDay: z.int().min(1).default(150),
    checkLockSeconds: z.int().min(1).default(30),
    appReservedConcurrency: z.int().min(1).nullable().default(null),
    fetcherReservedConcurrency: z.int().min(1).nullable().default(null),
    mcpCallsPerMemberPerMinute: ranged(1, 1000, 20),
    mcpCallsPerMemberPerHour: ranged(1, 10_000, 100),
    mcpCallsPerMemberPerDay: ranged(1, 100_000, 200),
    mcpStatsCallsPerMemberPerDay: ranged(1, 100_000, 50),
    mcpCallsPerDay: z.int().min(1).nullable().default(null),
    mcpConnectionsPerMember: ranged(1, 10, 3),
    mcpRegistrationsPerDay: ranged(1, 100_000, 100),
    mcpAuthorizeRequestsPerDay: ranged(1, 1_000_000, 2000),
    mcpTokenRequestsPerDay: ranged(1, 10_000_000, 20_000),
    mcpTokenRequestsPerGrantPerHour: ranged(1, 1000, 30),
  })
  .superRefine((l, ctx) => {
    const fail = (path: string[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message })
    const hops = l.maxRedirectHops + 1
    if (
      l.checkBudgetMs + l.webRiskTimeoutMs + l.responseMarginMs >
      l.appFunctionTimeoutSeconds * 1000
    )
      fail(
        ['checkBudgetMs'],
        'checkBudgetMs + webRiskTimeoutMs + responseMarginMs must be at most appFunctionTimeoutSeconds * 1000',
      )
    if (l.fetchTimeoutMs > l.checkBudgetMs)
      fail(['fetchTimeoutMs'], 'fetchTimeoutMs must be at most checkBudgetMs')
    if (l.fetcherFunctionTimeoutSeconds * 1000 < Math.min(l.fetchTimeoutMs * hops, l.checkBudgetMs))
      fail(
        ['fetcherFunctionTimeoutSeconds'],
        'fetcherFunctionTimeoutSeconds * 1000 must be at least the smaller of fetchTimeoutMs * (maxRedirectHops + 1) and checkBudgetMs',
      )
    if (l.linkChecksPerDay * 31 > 100_000)
      fail(
        ['linkChecksPerDay'],
        'linkChecksPerDay * 31 must be at most 100000 (the Web Risk free tier)',
      )
    if (l.linkChecksPerDay < hops)
      fail(['linkChecksPerDay'], 'linkChecksPerDay must be at least maxRedirectHops + 1')
    if (l.recheckChecksPerDay >= l.linkChecksPerDay)
      fail(['recheckChecksPerDay'], 'recheckChecksPerDay must be less than linkChecksPerDay')
    if (l.linkChecksPerDay - l.recheckChecksPerDay < hops)
      fail(
        ['recheckChecksPerDay'],
        'linkChecksPerDay - recheckChecksPerDay must be at least maxRedirectHops + 1 (one member check)',
      )
    if (l.linkChecksPerMemberPerDay < hops)
      fail(
        ['linkChecksPerMemberPerDay'],
        'linkChecksPerMemberPerDay must be at least maxRedirectHops + 1',
      )
    if (l.contactAssessmentsPerDay < l.contactMessagesPerDay)
      fail(
        ['contactAssessmentsPerDay'],
        'contactAssessmentsPerDay must be at least contactMessagesPerDay',
      )
    if (l.checkLockSeconds < l.appFunctionTimeoutSeconds)
      fail(['checkLockSeconds'], 'checkLockSeconds must be at least appFunctionTimeoutSeconds')
    if (
      l.mcpCallsPerMemberPerMinute > l.mcpCallsPerMemberPerHour ||
      l.mcpCallsPerMemberPerHour > l.mcpCallsPerMemberPerDay
    )
      fail(
        ['mcpCallsPerMemberPerHour'],
        'mcpCallsPerMemberPerMinute <= mcpCallsPerMemberPerHour <= mcpCallsPerMemberPerDay',
      )
    if (l.mcpStatsCallsPerMemberPerDay > l.mcpCallsPerMemberPerDay)
      fail(
        ['mcpStatsCallsPerMemberPerDay'],
        'mcpStatsCallsPerMemberPerDay must be at most mcpCallsPerMemberPerDay',
      )
    // 900 assumes the default account limit of 1,000; a lower real limit fails at deploy, loudly.
    const reserved = [
      l.appReservedConcurrency,
      l.fetcherReservedConcurrency,
      l.redirectReservedConcurrency,
    ]
    const set = reserved.filter((v): v is number => v !== null)
    if (set.length > 0 && set.reduce((a, b) => a + b, 0) > 900)
      fail(
        [],
        'reserved concurrency (app + fetcher + redirect) must add up to at most 900 so AWS keeps 100 unreserved',
      )
  })

export const MCP_PLAN_CALLS_PER_DAY = { free: 20_000, pro: 50_000 } as const

export type Limits = z.infer<typeof limitsSchema>

export const deployConfigSchema = z
  .strictObject({
    awsProfile: z.string(),
    expectedAccountId: z.string().regex(/^\d{12}$/, 'must be a 12-digit AWS account ID'),
    region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d+$/, 'must be an AWS region such as eu-west-1'),
    domain: z
      .string()
      .regex(
        /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
        'must be a lowercase domain such as example.com',
      )
      .refine((d) => !d.startsWith('www.'), 'must be the bare domain, without www.'),
    stackSlug: z
      .string()
      .regex(
        /^[a-z0-9]([a-z0-9-]{0,13}[a-z0-9])?$/,
        'must be 1-15 lowercase letters, digits and dashes, starting and ending with a letter or digit',
      )
      .optional(),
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
        'must be your Google account ID (digits only, shown in the app after the first sign-in)',
      ),
    subdomains: z
      .strictObject({
        app: label.default('app'),
        auth: label.default('auth'),
        mcp: label.default('mcp'),
      })
      .refine((s) => s.app !== s.auth, { message: 'app and auth must differ' })
      .default({ app: 'app', auth: 'auth', mcp: 'mcp' }),
    mailSubdomain: label.default('mail'),
    invitesEnabled: z.boolean().default(false),
    emailsEnabled: z.boolean().default(false),
    redirectWww: z.boolean().default(true),
    passUtmTags: z.boolean().default(true),
    appPricingPlan: z.enum(['free', 'pro', 'payAsYouGo']).default('free'),
    allowAiTraining: z.boolean().default(false),
    mcpEnabled: z.boolean().default(false),
    mcpPublished: z.boolean().default(false),
    mcpPaused: z.boolean().default(false),
    mcpPricingPlan: z
      .enum(['free', 'pro'], {
        error:
          'must be free or pro; payAsYouGo is not allowed for MCP because it has no bill ceiling',
      })
      .default('free'),
    mcpReservedConcurrency: z.int().min(1).default(10),
    mcpFunctionTimeoutSeconds: ranged(5, 29, 15),
    mcpWafRateLimitPer5Min: z.int().min(10).max(2_000_000_000).default(2000),
    mcpOauthWafRateLimitPer5Min: z.int().min(10).max(2_000_000_000).default(300),
    mcpInvocationsAlarmPer5Min: z.int().min(1).default(3000),
    mcpTableMaxWritesPerSecond: ranged(1, 1000, 20),
    mcpTableMaxReadsPerSecond: ranged(1, 1000, 40),
    mcpDistributionId: z
      .string()
      .regex(/^E[A-Z0-9]{8,20}$/, 'must be a CloudFront distribution ID such as E1ABCDEFGHIJKL')
      .nullable()
      .optional()
      .transform((v) => v ?? undefined),
    mcpOriginSecretVersionId: z
      .string()
      .regex(/^[A-Za-z0-9-]{32,64}$/, 'must be a Secrets Manager version ID')
      .nullable()
      .optional()
      .transform((v) => v ?? undefined),
    recaptcha: z
      .strictObject({
        projectId: z
          .string()
          .regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, 'must be a Google Cloud project ID'),
        siteKey: z
          .string()
          .regex(/^[A-Za-z0-9_-]{20,100}$/, 'must be a reCAPTCHA Enterprise site key'),
        minScore: z.number().min(0.1).max(0.9).default(0.5),
        publishForm: z.boolean().default(true),
        wafRule: z.boolean().default(true),
      })
      .nullable()
      .optional()
      .transform((v) => v ?? undefined),
    limits: limitsSchema,
  })
  .superRefine((c, ctx) => {
    const fail = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message })
    const l = c.limits
    if (c.mcpEnabled) {
      const names = [c.subdomains.app, c.subdomains.auth, c.subdomains.mcp, c.mailSubdomain]
      if (new Set(names).size !== names.length)
        fail(
          ['subdomains'],
          'subdomains.app, subdomains.auth, subdomains.mcp and mailSubdomain must all differ when mcpEnabled is true',
        )
      if (
        l.checkBudgetMs + l.webRiskTimeoutMs + l.responseMarginMs >
        c.mcpFunctionTimeoutSeconds * 1000
      )
        fail(
          ['mcpFunctionTimeoutSeconds'],
          'checkBudgetMs + webRiskTimeoutMs + responseMarginMs must be at most mcpFunctionTimeoutSeconds * 1000',
        )
      if (l.checkLockSeconds < c.mcpFunctionTimeoutSeconds)
        fail(
          ['limits', 'checkLockSeconds'],
          'checkLockSeconds must be at least mcpFunctionTimeoutSeconds',
        )
      const reserved = [
        l.appReservedConcurrency,
        l.fetcherReservedConcurrency,
        l.redirectReservedConcurrency,
      ].filter((v): v is number => v !== null)
      if (reserved.reduce((a, b) => a + b, 0) + c.mcpReservedConcurrency > 900)
        fail(
          ['mcpReservedConcurrency'],
          'reserved concurrency (app + fetcher + redirect + mcp) must add up to at most 900 so AWS keeps 100 unreserved',
        )
    }
    if (l.mcpCallsPerDay !== null && l.mcpCallsPerDay > MCP_PLAN_CALLS_PER_DAY[c.mcpPricingPlan])
      fail(
        ['limits', 'mcpCallsPerDay'],
        'limits.mcpCallsPerDay must be at most 20000 on mcpPricingPlan free and 50000 on pro',
      )
    if (c.mcpPublished && !c.mcpEnabled)
      fail(['mcpPublished'], 'mcpPublished needs mcpEnabled true')
    if (c.mcpPublished && c.mcpPricingPlan === 'pro' && !c.mcpDistributionId)
      fail(
        ['mcpDistributionId'],
        'mcpDistributionId is required to publish on mcpPricingPlan pro: copy it from the Mcp stack output McpDistributionId after subscribing the distribution to Pro',
      )
  })
  // Unset, the slug is the domain with dots as dashes.
  .transform((c) => ({ ...c, stackSlug: c.stackSlug ?? c.domain.replaceAll('.', '-') }))

export type DeployConfig = z.infer<typeof deployConfigSchema>

export function alertEmail(config: DeployConfig): string {
  return config.alertEmail ?? config.adminEmail
}

export function mcpCallsPerDay(config: DeployConfig): number {
  return config.limits.mcpCallsPerDay ?? MCP_PLAN_CALLS_PER_DAY[config.mcpPricingPlan]
}

export function mcpPublic(config: DeployConfig): boolean {
  return config.mcpEnabled && config.mcpPublished
}
