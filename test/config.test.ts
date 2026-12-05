import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { configPath, loadConfig } from '../config/load.js'
import {
  MCP_PLAN_CALLS_PER_DAY,
  alertEmail,
  deployConfigSchema,
  limitsSchema,
  mcpCallsPerDay,
  mcpPublic,
} from '../config/schema.js'
import { keyPaths } from './helpers/schema-keys.js'

const fixturePath = 'test/fixtures/deploy.json'
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Record<string, unknown>
const dir = mkdtempSync(join(tmpdir(), 'deploy-config-'))
let counter = 0

function load(overrides: Record<string, unknown>) {
  const path = join(dir, `case-${counter++}.json`)
  writeFileSync(path, JSON.stringify({ ...fixture, ...overrides }))
  return loadConfig(path)
}

const withLimits = (limits: Record<string, unknown>) => ({
  limits: { ...(fixture.limits as object), ...limits },
})

describe('loadConfig', () => {
  it('loads the fixture', () => {
    expect(loadConfig(fixturePath).limits.redirectReservedConcurrency).toBeNull()
  })

  it.each([false, 2, 4, 6])('accepts limits.requestDigestEveryHours %s', (every) => {
    expect(
      load(withLimits({ requestDigestEveryHours: every })).limits.requestDigestEveryHours,
    ).toBe(every)
  })

  it.each([true, null, 0, 1, 3, 5, 7, 8, 9, 10, 11, 12, 24, -6, 6.5, '6'])(
    'refuses limits.requestDigestEveryHours %s',
    (every) => {
      expect(() => load(withLimits({ requestDigestEveryHours: every }))).toThrow(
        'limits.requestDigestEveryHours',
      )
    },
  )

  it('loads the example file', () => {
    expect(() => loadConfig('config/deploy.example.json')).not.toThrow()
  })

  it('shows every schema setting except recaptcha.* in the example file', () => {
    const example = JSON.parse(readFileSync('config/deploy.example.json', 'utf8')) as unknown
    const has = (path: string) =>
      path.split('.').reduce<unknown>((node, key) => {
        if (node === undefined || node === null) return undefined
        return (node as Record<string, unknown>)[key]
      }, example) !== undefined
    const missing = keyPaths(deployConfigSchema).filter(
      (path) => !path.startsWith('recaptcha.') && !has(path),
    )
    expect(missing).toEqual([])
  })

  it('keyPaths pins four known paths', () => {
    expect(keyPaths(deployConfigSchema)).toEqual(
      expect.arrayContaining([
        'stackSlug',
        'subdomains.auth',
        'limits.fetcherReservedConcurrency',
        'recaptcha.wafRule',
      ]),
    )
  })

  it('defaults subdomains', () => {
    const config = loadConfig(fixturePath)
    expect(config.subdomains).toEqual({ app: 'app', auth: 'auth', mcp: 'mcp' })
    expect(config.adminGoogleSub).toBe('1234567890')
  })

  it('defaults the mail subdomain and rollout switches', () => {
    const config = load({})
    expect(config.invitesEnabled).toBe(false)
    expect(config.emailsEnabled).toBe(false)
    expect(config.mailSubdomain).toBe('mail')
  })

  it('passes UTM tags by default and accepts only a boolean switch', () => {
    expect(load({}).passUtmTags).toBe(true)
    expect(load({ passUtmTags: false }).passUtmTags).toBe(false)
    expect(() => load({ passUtmTags: 1 })).toThrow('passUtmTags')
  })

  it('puts the app distribution on the free plan by default and accepts only known plans', () => {
    expect(load({}).appPricingPlan).toBe('free')
    expect(load({ appPricingPlan: 'pro' }).appPricingPlan).toBe('pro')
    expect(load({ appPricingPlan: 'payAsYouGo' }).appPricingPlan).toBe('payAsYouGo')
    expect(() => load({ appPricingPlan: 'business' })).toThrow('appPricingPlan')
  })

  describe('recaptcha', () => {
    const block = {
      projectId: 'my-project-123',
      siteKey: '6LdAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    }

    it('is undefined when unset or null', () => {
      expect(load({}).recaptcha).toBeUndefined()
      expect(load({ recaptcha: null }).recaptcha).toBeUndefined()
    })

    it('parses a valid block and applies defaults', () => {
      expect(load({ recaptcha: block }).recaptcha).toEqual({
        ...block,
        minScore: 0.5,
        publishForm: true,
        wafRule: true,
      })
    })

    it.each<[string, Record<string, unknown>]>([
      ['recaptcha.publishForm', { publishForm: 'yes' }],
      ['recaptcha.minScore', { minScore: 0.95 }],
      ['recaptcha.projectId', { projectId: 'Bad_Project' }],
      ['recaptcha', { extra: true }],
    ])('rejects %s', (name, bad) => {
      expect(() => load({ recaptcha: { ...block, ...bad } })).toThrow(name)
    })
  })

  it('refuses a domain that starts with www, since www redirects to the bare domain', () => {
    expect(() => load({ domain: 'www.example.com' })).toThrow('domain: must be the bare domain')
  })

  it('redirects www by default and accepts only a boolean switch', () => {
    expect(load({}).redirectWww).toBe(true)
    expect(load({ redirectWww: false }).redirectWww).toBe(false)
    expect(() => load({ redirectWww: 'yes' })).toThrow('redirectWww')
  })

  it('rejects a www or uppercase mailSubdomain', () => {
    expect(() => load({ mailSubdomain: 'www' })).toThrow('mailSubdomain: must not be www')
    expect(() => load({ mailSubdomain: 'Mail' })).toThrow('mailSubdomain')
  })

  it('fills a missing subdomain with its default', () => {
    expect(load({ subdomains: { app: 'manage' } }).subdomains).toEqual({
      app: 'manage',
      auth: 'auth',
      mcp: 'mcp',
    })
  })

  it('requires adminGoogleSub', () => {
    expect(() => load({ adminGoogleSub: null })).toThrow('adminGoogleSub')
    const path = join(dir, `case-${counter++}.json`)
    const { adminGoogleSub: _omit, ...rest } = fixture
    void _omit
    writeFileSync(path, JSON.stringify(rest))
    expect(() => loadConfig(path)).toThrow('adminGoogleSub')
  })

  it('sends alerts to adminEmail unless alertEmail is set', () => {
    expect(alertEmail(loadConfig(fixturePath))).toBe('ops@example.com')
    expect(alertEmail(load({ alertEmail: null }))).toBe('ops@example.com')
    expect(alertEmail(load({ alertEmail: 'alerts@example.com' }))).toBe('alerts@example.com')
  })

  it('rejects an alertEmail that is not an email', () => {
    expect(() => load({ alertEmail: 'not-an-email' })).toThrow('alertEmail')
  })

  it('loads the site contact fields and leaves googleAnalyticsId unset', () => {
    const config = loadConfig(fixturePath)
    expect(config.contactEmail).toBe('contact@example.com')
    expect(config.operatorName).toBe('Example Operator')
    expect(config.googleAnalyticsId).toBeUndefined()
  })

  it('accepts a GA4 measurement id and treats null as unset', () => {
    expect(load({ googleAnalyticsId: 'G-ABC123XYZ' }).googleAnalyticsId).toBe('G-ABC123XYZ')
    expect(load({ googleAnalyticsId: null }).googleAnalyticsId).toBeUndefined()
  })

  it.each(['', 'UA-1234-1', 'G-abc', 'G-1', 'GTM-ABCD'])(
    'rejects googleAnalyticsId %j',
    (googleAnalyticsId) => {
      expect(() => load({ googleAnalyticsId })).toThrow('googleAnalyticsId')
    },
  )

  it('rejects a contactEmail that is not an email', () => {
    expect(() => load({ contactEmail: 'nope' })).toThrow('contactEmail')
  })

  it.each(['', 'x'.repeat(101)])('rejects operatorName of length %#', (operatorName) => {
    expect(() => load({ operatorName })).toThrow('operatorName')
  })

  it('requires contactEmail', () => {
    const path = join(dir, `case-${counter++}.json`)
    const { contactEmail: _omit, ...rest } = fixture
    void _omit
    writeFileSync(path, JSON.stringify(rest))
    expect(() => loadConfig(path)).toThrow('contactEmail')
  })

  it('accepts a Google account id', () => {
    expect(load({ adminGoogleSub: '100000000000000000001' }).adminGoogleSub).toBe(
      '100000000000000000001',
    )
  })

  it.each(['', 'abc', '1'.repeat(256)])('rejects adminGoogleSub %j', (adminGoogleSub) => {
    expect(() => load({ adminGoogleSub })).toThrow('adminGoogleSub')
  })

  it.each(['www', 'App', 'a.b', '-a', 'a'.repeat(64)])('rejects subdomain %s', (app) => {
    expect(() => load({ subdomains: { app } })).toThrow('subdomains.app')
  })

  it('rejects www with its own message', () => {
    expect(() => load({ subdomains: { app: 'www' } })).toThrow('subdomains.app: must not be www')
  })

  it('rejects identical app and auth subdomains', () => {
    expect(() => load({ subdomains: { app: 'x', auth: 'x' } })).toThrow(
      'subdomains: app and auth must differ',
    )
  })

  it('rejects unknown subdomain keys', () => {
    expect(() => load({ subdomains: { foo: 'x' } })).toThrow('subdomains')
  })

  it('applies limit defaults', () => {
    expect(load({ limits: {} }).limits).toEqual({
      linksPerUserPerDay: 20,
      redirectReservedConcurrency: null,
      monthlyBudgetUsd: 30,
      wafRateLimitPer5Min: 2000,
      appWafRateLimitPer5Min: 300,
      openInvitesPerMember: 5,
      inviteExpiryDays: 3,
      inviteMemoryDays: 90,
      inviteEmailsPerDay: 500,
      pendingRequestDays: 14,
      rejectionCooldownDays: 30,
      requestReasonMaxChars: 500,
      strangerCleanupDays: 7,
      deletedLinkRecoveryDays: 7,
      deletedAccountRecoveryDays: 7,
      editCooldownHours: 24,
      recheckIntervalDays: 7,
      recheckLookbackDays: 7,
      recheckBatchSize: 50,
      recheckConcurrency: 2,
      recheckMaxLinksPerNight: 500,
      maxRedirectHops: 5,
      fetchTimeoutMs: 2000,
      webRiskTimeoutMs: 2000,
      checkBudgetMs: 8000,
      appFunctionTimeoutSeconds: 15,
      fetcherFunctionTimeoutSeconds: 10,
      responseMarginMs: 2000,
      blocklistCacheSeconds: 60,
      requestDigestHourLocal: 9,
      requestDigestEveryHours: false,
      cleanupHourLocal: 3,
      contactMessageDays: 90,
      contactMessagesPerDay: 50,
      contactAssessmentsPerDay: 200,
      contactRateLimitPer5Min: 10,
      linkChecksPerDay: 3000,
      recheckChecksPerDay: 1000,
      linkChecksPerMemberPerDay: 150,
      checkLockSeconds: 30,
      appReservedConcurrency: null,
      fetcherReservedConcurrency: null,
      mcpCallsPerMemberPerMinute: 20,
      mcpCallsPerMemberPerHour: 100,
      mcpCallsPerMemberPerDay: 200,
      mcpStatsCallsPerMemberPerDay: 50,
      mcpCallsPerDay: null,
      mcpConnectionsPerMember: 3,
      mcpRegistrationsPerDay: 100,
      mcpAuthorizeRequestsPerDay: 2000,
      mcpTokenRequestsPerDay: 20000,
      mcpTokenRequestsPerGrantPerHour: 30,
    })
  })

  it.each<[string, number, number]>([
    ['wafRateLimitPer5Min', 10, 2_000_000_000],
    ['appWafRateLimitPer5Min', 10, 2_000_000_000],
    ['openInvitesPerMember', 0, 50],
    ['inviteExpiryDays', 1, 30],
    ['inviteMemoryDays', 0, 365],
    ['inviteEmailsPerDay', 0, 10000],
    ['pendingRequestDays', 1, 90],
    ['rejectionCooldownDays', 0, 365],
    ['requestReasonMaxChars', 50, 2000],
    ['strangerCleanupDays', 1, 30],
    ['deletedLinkRecoveryDays', 1, 30],
    ['deletedAccountRecoveryDays', 1, 30],
    ['editCooldownHours', 0, 168],
    ['recheckIntervalDays', 1, 90],
    ['recheckLookbackDays', 1, 90],
    ['recheckBatchSize', 1, 500],
    ['recheckConcurrency', 1, 10],
    ['recheckMaxLinksPerNight', 1, 10000],
    ['maxRedirectHops', 0, 10],
    ['fetchTimeoutMs', 200, 5000],
    ['webRiskTimeoutMs', 200, 5000],
    ['checkBudgetMs', 2000, 20000],
    ['appFunctionTimeoutSeconds', 5, 29],
    ['fetcherFunctionTimeoutSeconds', 2, 29],
    ['responseMarginMs', 500, 10000],
    ['blocklistCacheSeconds', 0, 300],
    ['requestDigestHourLocal', 0, 23],
    ['cleanupHourLocal', 0, 23],
    ['contactMessageDays', 7, 365],
    ['contactMessagesPerDay', 1, 1000],
    ['contactAssessmentsPerDay', 1, 10000],
    ['contactRateLimitPer5Min', 10, 2_000_000_000],
  ])('bounds limits.%s to %i..%i', (key, min, max) => {
    expect(() => load(withLimits({ [key]: min - 1 }))).toThrow(`limits.${key}`)
    expect(() => load(withLimits({ [key]: max + 1 }))).toThrow(`limits.${key}`)
  })

  it('rejects a fractional maxRedirectHops', () => {
    expect(() => load(withLimits({ maxRedirectHops: 1.5 }))).toThrow('limits.maxRedirectHops')
  })

  it.each<[Record<string, unknown>, string]>([
    [
      { checkBudgetMs: 12000 },
      'limits.checkBudgetMs: checkBudgetMs + webRiskTimeoutMs + responseMarginMs must be at most appFunctionTimeoutSeconds * 1000',
    ],
    [
      { fetchTimeoutMs: 5000, checkBudgetMs: 4000 },
      'limits.fetchTimeoutMs: fetchTimeoutMs must be at most checkBudgetMs',
    ],
    [
      { fetcherFunctionTimeoutSeconds: 7 },
      'limits.fetcherFunctionTimeoutSeconds: fetcherFunctionTimeoutSeconds * 1000 must be at least the smaller of fetchTimeoutMs * (maxRedirectHops + 1) and checkBudgetMs',
    ],
    [
      { linkChecksPerDay: 3226 },
      'limits.linkChecksPerDay: linkChecksPerDay * 31 must be at most 100000 (the Web Risk free tier)',
    ],
    [
      { linkChecksPerDay: 5, recheckChecksPerDay: 0 },
      'limits.linkChecksPerDay: linkChecksPerDay must be at least maxRedirectHops + 1',
    ],
    [
      { recheckChecksPerDay: 3000 },
      'limits.recheckChecksPerDay: recheckChecksPerDay must be less than linkChecksPerDay',
    ],
    [
      { linkChecksPerDay: 10, recheckChecksPerDay: 5 },
      'limits.recheckChecksPerDay: linkChecksPerDay - recheckChecksPerDay must be at least maxRedirectHops + 1 (one member check)',
    ],
    [{ checkBudgetMs: 1999 }, 'limits.checkBudgetMs'],
    [
      { linkChecksPerMemberPerDay: 5 },
      'limits.linkChecksPerMemberPerDay: linkChecksPerMemberPerDay must be at least maxRedirectHops + 1',
    ],
    [
      { contactAssessmentsPerDay: 10, contactMessagesPerDay: 50 },
      'limits.contactAssessmentsPerDay: contactAssessmentsPerDay must be at least contactMessagesPerDay',
    ],
    [
      { checkLockSeconds: 14 },
      'limits.checkLockSeconds: checkLockSeconds must be at least appFunctionTimeoutSeconds',
    ],
    [
      { appReservedConcurrency: 500, fetcherReservedConcurrency: 401 },
      'limits: reserved concurrency (app + fetcher + redirect) must add up to at most 900 so AWS keeps 100 unreserved',
    ],
  ])('rejects cross-limit %j', (limits, message) => {
    expect(() => load(withLimits(limits))).toThrow(message)
  })

  it.each<Record<string, unknown>>([
    { linkChecksPerDay: 3225 },
    { linkChecksPerDay: 11, recheckChecksPerDay: 5 },
    { checkBudgetMs: 2000 },
    { checkBudgetMs: 12000, appFunctionTimeoutSeconds: 16, fetcherFunctionTimeoutSeconds: 12 },
    { fetcherFunctionTimeoutSeconds: 2, maxRedirectHops: 0 },
    {
      appReservedConcurrency: 500,
      fetcherReservedConcurrency: 300,
      redirectReservedConcurrency: 100,
    },
  ])('loads limits %j', (limits) => {
    expect(() => load(withLimits(limits))).not.toThrow()
  })

  it('names the field path for a bad account id', () => {
    expect(() => load({ expectedAccountId: '12345' })).toThrow(
      'expectedAccountId: must be a 12-digit AWS account ID',
    )
  })

  it('rejects unknown keys', () => {
    expect(() => load({ foo: 1 })).toThrow()
  })

  it.each(['+04:00', 'Mars/Base'])('rejects time zone %s', (timeZone) => {
    expect(() => load({ timeZone })).toThrow('timeZone')
  })

  it.each(['UTC', 'Asia/Kolkata', 'Europe/Kyiv'])('accepts time zone %s', (timeZone) => {
    expect(load({ timeZone }).timeZone).toBe(timeZone)
  })

  it('validates redirectReservedConcurrency', () => {
    expect(() => load(withLimits({ redirectReservedConcurrency: 0 }))).toThrow(
      'limits.redirectReservedConcurrency',
    )
    expect(
      load(withLimits({ redirectReservedConcurrency: 50 })).limits.redirectReservedConcurrency,
    ).toBe(50)
  })

  it('rejects an uppercase domain', () => {
    expect(() => load({ domain: 'Example.com' })).toThrow('domain')
  })

  it('derives the stack slug from the domain when stackSlug is unset', () => {
    expect(load({}).stackSlug).toBe('example-com')
    expect(load({ domain: 'a.b.example.com' }).stackSlug).toBe('a-b-example-com')
  })

  it('keeps a derived stack slug longer than 15 characters', () => {
    expect(load({ domain: 'long-domain.example.com' }).stackSlug).toBe('long-domain-example-com')
  })

  it.each(['x', 'shortlinks', 'my-links-2', 'a'.repeat(15)])('accepts stackSlug %s', (slug) => {
    expect(load({ stackSlug: slug }).stackSlug).toBe(slug)
  })

  it.each(['a'.repeat(16), 'MyLinks', 'my_links', '-links', 'links-', '', 'my.links'])(
    'rejects stackSlug %j',
    (slug) => {
      expect(() => load({ stackSlug: slug })).toThrow('stackSlug')
    },
  )

  it('points at the example file when the config is missing', () => {
    expect(() => loadConfig(join(dir, 'missing.json'))).toThrow('config/deploy.example.json')
  })
})

describe('configPath', () => {
  it('honours SHORTLINKS_CONFIG', () => {
    expect(configPath({ SHORTLINKS_CONFIG: 'x.json' })).toMatch(/\/x\.json$/)
  })

  it('defaults to config/deploy.json', () => {
    expect(configPath({})).toMatch(/config\/deploy\.json$/)
  })
})

describe('mcp limits', () => {
  it('has the defaults', () => {
    expect(limitsSchema.parse({})).toMatchObject({
      mcpCallsPerMemberPerMinute: 20,
      mcpCallsPerMemberPerHour: 100,
      mcpCallsPerMemberPerDay: 200,
      mcpStatsCallsPerMemberPerDay: 50,
      mcpCallsPerDay: null,
      mcpConnectionsPerMember: 3,
      mcpRegistrationsPerDay: 100,
      mcpAuthorizeRequestsPerDay: 2000,
      mcpTokenRequestsPerDay: 20000,
      mcpTokenRequestsPerGrantPerHour: 30,
    })
  })

  it('keeps the windows in order', () => {
    expect(limitsSchema.safeParse({ mcpCallsPerMemberPerMinute: 101 }).success).toBe(false)
  })

  it('keeps stats calls within the daily total', () => {
    expect(limitsSchema.safeParse({ mcpStatsCallsPerMemberPerDay: 201 }).success).toBe(false)
  })

  it('rejects out of range values', () => {
    expect(limitsSchema.safeParse({ mcpConnectionsPerMember: 11 }).success).toBe(false)
    expect(limitsSchema.safeParse({ mcpCallsPerDay: 0 }).success).toBe(false)
  })

  it('names the plan defaults', () => {
    expect(MCP_PLAN_CALLS_PER_DAY).toEqual({ free: 20000, pro: 50000 })
  })
})

describe('mcp deploy settings', () => {
  it('defaults every setting', () => {
    const config = loadConfig(fixturePath)
    expect(config.mcpEnabled).toBe(false)
    expect(config.mcpPublished).toBe(false)
    expect(config.allowAiTraining).toBe(false)
    expect(config.subdomains.mcp).toBe('mcp')
    expect(config.mcpReservedConcurrency).toBe(10)
    expect(config.mcpDistributionId).toBeUndefined()
    expect(config.mcpOriginSecretVersionId).toBeUndefined()
  })

  it('publishes only when enabled and published', () => {
    expect(mcpPublic(load({ mcpEnabled: true }))).toBe(false)
    expect(mcpPublic(load({ mcpEnabled: true, mcpPublished: true }))).toBe(true)
  })

  it('validates the origin secret version id', () => {
    expect(() => load({ mcpOriginSecretVersionId: 'nope' })).toThrow('mcpOriginSecretVersionId')
    expect(() =>
      load({ mcpOriginSecretVersionId: 'a1b2c3d4-0000-1111-2222-333344445555' }),
    ).not.toThrow()
  })

  it('refuses payAsYouGo for MCP', () => {
    expect(() => load({ mcpPricingPlan: 'payAsYouGo' })).toThrow(
      'payAsYouGo is not allowed for MCP',
    )
  })

  it('picks the daily call total from the plan or the limit', () => {
    expect(mcpCallsPerDay(load({ mcpPricingPlan: 'pro' }))).toBe(50000)
    expect(
      mcpCallsPerDay(load({ mcpPricingPlan: 'pro', ...withLimits({ mcpCallsPerDay: 1000 }) })),
    ).toBe(1000)
  })

  it('rejects a bad distribution id', () => {
    expect(() => load({ mcpDistributionId: 'nope' })).toThrow('mcpDistributionId')
  })

  describe('MCP cross-setting rules', () => {
    const raw = fixture as { limits: Record<string, unknown> }
    const parse = (o: Record<string, unknown>) => deployConfigSchema.safeParse({ ...raw, ...o })
    const messages = (o: Record<string, unknown>) => {
      const r = parse(o)
      return r.success ? [] : r.error.issues.map((x) => x.message)
    }
    const ID = 'E1ABCDEFGHIJKL'

    it('refuses clashing subdomains only when MCP is on', () => {
      expect(
        messages({ mcpEnabled: true, subdomains: { app: 'app', auth: 'auth', mcp: 'mail' } }),
      ).toContain(
        'subdomains.app, subdomains.auth, subdomains.mcp and mailSubdomain must all differ when mcpEnabled is true',
      )
      expect(
        parse({ subdomains: { app: 'mail', auth: 'auth', mcp: 'mcp' }, mailSubdomain: 'mail' })
          .success,
      ).toBe(true)
    })

    it('caps the daily calls by plan', () => {
      const limits = { ...raw.limits, mcpCallsPerDay: 20001 }
      expect(parse({ limits }).success).toBe(false)
      expect(
        parse({
          limits: { ...raw.limits, mcpCallsPerDay: 50000 },
          mcpPricingPlan: 'pro',
          mcpDistributionId: ID,
        }).success,
      ).toBe(true)
    })

    it('keeps the check inside the MCP timeout', () => {
      expect(parse({ mcpEnabled: true, mcpFunctionTimeoutSeconds: 11 }).success).toBe(false)
    })

    it('keeps the check lock at least the MCP timeout', () => {
      expect(
        messages({
          mcpEnabled: true,
          mcpFunctionTimeoutSeconds: 29,
          limits: { ...raw.limits, checkBudgetMs: 8000, checkLockSeconds: 28 },
        }),
      ).toContain('checkLockSeconds must be at least mcpFunctionTimeoutSeconds')
    })

    it('caps the total reserved concurrency with MCP', () => {
      expect(
        parse({
          mcpEnabled: true,
          mcpReservedConcurrency: 10,
          limits: { ...raw.limits, appReservedConcurrency: 891 },
        }).success,
      ).toBe(false)
    })

    it('refuses publishing while MCP is off', () => {
      expect(messages({ mcpPublished: true })).toContain('mcpPublished needs mcpEnabled true')
    })

    it('needs the distribution id to publish on Pro', () => {
      expect(parse({ mcpEnabled: true, mcpPricingPlan: 'pro' }).success).toBe(true)
      expect(
        messages({ mcpEnabled: true, mcpPublished: true, mcpPricingPlan: 'pro' }).join(),
      ).toContain('mcpDistributionId is required to publish on mcpPricingPlan pro')
      expect(
        parse({
          mcpEnabled: true,
          mcpPublished: true,
          mcpPricingPlan: 'pro',
          mcpDistributionId: ID,
        }).success,
      ).toBe(true)
      expect(parse({ mcpEnabled: true, mcpPublished: true, mcpPricingPlan: 'free' }).success).toBe(
        true,
      )
    })
  })
})
