import { describe, expect, it } from 'vitest'
import { errorText, shortUrl, statsQuery, statusText } from '../app/src/format.js'

describe('shortUrl', () => {
  it('drops the first hostname label', () => {
    expect(shortUrl('abc', 'app.example.com')).toBe('https://example.com/abc')
    expect(shortUrl('abc', 'manage.example.co.uk')).toBe('https://example.co.uk/abc')
  })
})

describe('errorText', () => {
  it('maps error codes', () => {
    expect(errorText(409, { error: 'code_taken' })).toBe(
      'That code is taken (codes are never reused).',
    )
    expect(
      errorText(400, {
        error: 'invalid_destination',
        message: 'Destination must be an http(s) URL.',
      }),
    ).toBe('Destination must be an http(s) URL.')
    expect(errorText(503, { error: 'unavailable' })).toBe(
      'Temporarily unavailable. Try again in a minute.',
    )
    expect(errorText(400, { error: 'invalid_cursor' })).toBe('The list changed. Reload the page.')
    expect(errorText(400, { error: 'invalid_range' })).toBe('Check the form.')
    expect(errorText(500, undefined)).toBe('Something went wrong.')
  })
})

describe('statsQuery', () => {
  it('builds the query string', () => {
    expect(statsQuery('', '')).toBe('')
    expect(statsQuery('2026-11-01', '')).toBe('?from=2026-11-01')
    expect(statsQuery('', '2026-11-30')).toBe('?to=2026-11-30')
    expect(statsQuery('2026-11-01', '2026-11-30')).toBe('?from=2026-11-01&to=2026-11-30')
  })
})

describe('errorText for link safety', () => {
  it('returns the server message', () => {
    for (const error of [
      'link_refused',
      'check_unavailable',
      'daily_limit',
      'check_busy',
      'confirm_private_suffix',
      'entry_exists',
      'preview_pending',
    ]) {
      expect(
        errorText(400, { error, message: 'Google Web Risk lists this address as unsafe.' }),
      ).toBe('Google Web Risk lists this address as unsafe.')
    }
    expect(errorText(400, { error: 'link_refused' })).toBe('Something went wrong.')
  })
})

describe('statusText', () => {
  it('maps the flags', () => {
    expect(statusText({ status: 'removed' })).toBe('deleted')
    expect(statusText({ status: 'disabled', safetyDisabled: {}, ownerDisabled: true })).toBe(
      'blocked by a safety check',
    )
    expect(statusText({ status: 'disabled', adminDisabled: true })).toBe('disabled by admin')
    expect(statusText({ status: 'disabled', ownerDisabled: true })).toBe('disabled')
    expect(statusText({ status: 'active' })).toBe('active')
  })
})
