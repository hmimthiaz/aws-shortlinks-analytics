import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { parseSettings, settingsFromConfig } from '../src/shared/settings.js'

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
    expect(s).not.toHaveProperty('contactForm')
  })

  it('maps recaptcha config to contactForm', () => {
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
    expect(withRecaptcha.contactForm).toEqual({
      projectId: 'example-project',
      siteKey: 'abcdefghijklmnopqrstu',
      minScore: 0.6,
      publishForm: false,
    })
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

  it('round-trips contactForm', () => {
    const withForm = {
      ...s,
      contactForm: {
        projectId: 'example-project',
        siteKey: 'abcdefghijklmnopqrstu',
        minScore: 0.5,
        publishForm: true,
      },
    }
    expect(parseSettings(JSON.stringify(withForm))).toEqual(withForm)
  })

  it('rejects a contactForm minScore outside 0.1-0.9', () => {
    const bad = {
      ...s,
      contactForm: {
        projectId: 'example-project',
        siteKey: 'abcdefghijklmnopqrstu',
        minScore: 1,
        publishForm: true,
      },
    }
    expect(() => parseSettings(JSON.stringify(bad))).toThrow(
      'Invalid SETTINGS: contactForm.minScore',
    )
  })
})
