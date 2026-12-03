import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { configPath, loadConfig } from '../config/load.js'
import { alertEmail } from '../config/schema.js'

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

  it('loads the example file', () => {
    expect(() => loadConfig('config/deploy.example.json')).not.toThrow()
  })

  it('defaults subdomains and leaves adminGoogleSub unset', () => {
    const config = loadConfig(fixturePath)
    expect(config.subdomains).toEqual({ app: 'app', auth: 'auth' })
    expect(config.adminGoogleSub).toBeUndefined()
  })

  it('fills a missing subdomain with its default', () => {
    expect(load({ subdomains: { app: 'manage' } }).subdomains).toEqual({
      app: 'manage',
      auth: 'auth',
    })
  })

  it('treats a null adminGoogleSub as unset', () => {
    expect(load({ adminGoogleSub: null }).adminGoogleSub).toBeUndefined()
    expect(loadConfig('config/deploy.example.json').adminGoogleSub).toBeUndefined()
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
    expect(load({ adminGoogleSub: '110169484474386276334' }).adminGoogleSub).toBe(
      '110169484474386276334',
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

  it('rejects the old admin subdomain key', () => {
    expect(() => load({ subdomains: { admin: 'admin' } })).toThrow('subdomains')
  })

  it('applies limit defaults', () => {
    expect(load({ limits: {} }).limits).toEqual({
      linksPerUserPerDay: 20,
      redirectReservedConcurrency: null,
      monthlyBudgetUsd: 30,
      wafRateLimitPer5Min: 2000,
    })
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
