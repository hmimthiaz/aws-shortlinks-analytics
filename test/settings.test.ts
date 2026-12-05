import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import {
  contactApiEnabled,
  contactFormPublished,
  parseSettings,
  settingsFromConfig,
} from '../src/shared/settings.js'

const config = loadConfig('test/fixtures/deploy.json')
const s = settingsFromConfig(config, { app: 'app.example.com' })

describe('settingsFromConfig', () => {
  it('maps config to runtime settings', () => {
    expect(s).toEqual({
      domain: 'example.com',
      timeZone: 'Asia/Dubai',
      contactEmail: 'contact@example.com',
      appOrigin: 'https://app.example.com',
      mailFrom: 'no-reply@mail.example.com',
      invitesEnabled: false,
      emailsEnabled: false,
      limits: config.limits,
    })
    expect(s).not.toHaveProperty('recaptcha')
  })

  it('maps recaptcha config to recaptcha', () => {
    const withRecaptcha = settingsFromConfig(
      {
        ...config,
        recaptcha: {
          projectId: 'example-project',
          siteKey: 'abcdefghijklmnopqrstu',
          minScore: 0.6,
          publishForm: false,
          wafRule: true,
        },
      },
      { app: 'app.example.com' },
    )
    expect(withRecaptcha.recaptcha).toEqual({
      projectId: 'example-project',
      siteKey: 'abcdefghijklmnopqrstu',
      minScore: 0.6,
      publishForm: false,
    })
  })
})

describe('contact switches', () => {
  const recaptcha = {
    projectId: 'example-project',
    siteKey: 'abcdefghijklmnopqrstu',
    minScore: 0.5,
    wafRule: true,
  }
  const states = [
    { name: 'recaptcha unset', recaptcha: undefined, api: false, form: false },
    {
      name: 'recaptcha with publishForm',
      recaptcha: { ...recaptcha, publishForm: true },
      api: true,
      form: true,
    },
    {
      name: 'recaptcha with publishForm false (staged release)',
      recaptcha: { ...recaptcha, publishForm: false },
      api: true,
      form: false,
    },
  ]

  it.each(states)('$name: API $api, form $form', ({ recaptcha, api, form }) => {
    const deploy = { ...config, recaptcha }
    const runtime = settingsFromConfig(deploy, { app: 'app.example.com' })
    expect(contactApiEnabled(deploy)).toBe(api)
    expect(contactApiEnabled(runtime)).toBe(api)
    expect(contactFormPublished(deploy)).toBe(form)
    expect(contactFormPublished(runtime)).toBe(form)
  })
})

describe('parseSettings', () => {
  it('round-trips', () => {
    expect(parseSettings(JSON.stringify(s))).toEqual(s)
  })

  it('rejects non-JSON', () => {
    expect(() => parseSettings('{')).toThrow('Invalid SETTINGS: not JSON')
  })

  it('rejects extra keys', () => {
    expect(() => parseSettings(JSON.stringify({ ...s, x: 1 }))).toThrow('Invalid SETTINGS')
  })

  it('rejects cross-limit violations', () => {
    const bad = { ...s, limits: { ...s.limits, checkLockSeconds: 14 } }
    expect(() => parseSettings(JSON.stringify(bad))).toThrow(
      'limits.checkLockSeconds: checkLockSeconds must be at least appFunctionTimeoutSeconds',
    )
  })

  it('rejects a non-https appOrigin', () => {
    const bad = { ...s, appOrigin: 'http://app.example.com' }
    expect(() => parseSettings(JSON.stringify(bad))).toThrow('appOrigin')
  })

  it('fills limit defaults', () => {
    expect(parseSettings(JSON.stringify({ ...s, limits: {} })).limits.maxRedirectHops).toBe(5)
  })

  it('round-trips recaptcha', () => {
    const withForm = {
      ...s,
      recaptcha: {
        projectId: 'example-project',
        siteKey: 'abcdefghijklmnopqrstu',
        minScore: 0.5,
        publishForm: true,
      },
    }
    expect(parseSettings(JSON.stringify(withForm))).toEqual(withForm)
  })

  it('rejects a recaptcha minScore outside 0.1-0.9', () => {
    const bad = {
      ...s,
      recaptcha: {
        projectId: 'example-project',
        siteKey: 'abcdefghijklmnopqrstu',
        minScore: 1,
        publishForm: true,
      },
    }
    expect(() => parseSettings(JSON.stringify(bad))).toThrow('Invalid SETTINGS: recaptcha.minScore')
  })
})

describe('mcp settings', () => {
  const on = settingsFromConfig({ ...config, mcpEnabled: true }, { app: 'app.example.com' })

  it('has no mcp key when MCP is off', () => {
    expect('mcp' in s).toBe(false)
  })

  it('carries host, cap, paused and published when MCP is on', () => {
    expect(on.mcp).toEqual({
      host: 'mcp.example.com',
      callsPerDay: 20000,
      paused: false,
      published: false,
    })
    const published = settingsFromConfig(
      { ...config, mcpEnabled: true, mcpPublished: true },
      { app: 'app.example.com' },
    )
    expect(published.mcp?.published).toBe(true)
  })

  it('round-trips mcp', () => {
    expect(parseSettings(JSON.stringify(on))).toEqual(on)
  })

  it('rejects extra keys in mcp', () => {
    const bad = {
      ...on,
      mcp: { host: 'x', callsPerDay: 1, paused: false, published: false, extra: 1 },
    }
    expect(() => parseSettings(JSON.stringify(bad))).toThrow('Invalid SETTINGS')
  })
})
