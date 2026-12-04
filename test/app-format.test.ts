import { describe, expect, it } from 'vitest'
import {
  countText,
  errorText,
  formatDate,
  formatDateTime,
  longDate,
  statsQuery,
} from '../app/src/format.js'

describe('errorText', () => {
  it('maps error codes', () => {
    expect(errorText({ error: 'code_taken' })).toBe('That code is taken (codes are never reused).')
    expect(
      errorText({
        error: 'invalid_destination',
        message: 'Destination must be an http(s) URL.',
      }),
    ).toBe('Destination must be an http(s) URL.')
    expect(errorText({ error: 'unavailable' })).toBe(
      'Temporarily unavailable. Try again in a minute.',
    )
    expect(errorText({ error: 'invalid_cursor' })).toBe('The list changed. Reload the page.')
    expect(errorText({ error: 'invalid_range' })).toBe('Check the form.')
    expect(errorText(undefined)).toBe('Something went wrong.')
  })

  it('shows the server message for a link its owner switched off', () => {
    expect(
      errorText({ error: 'owner_disabled', message: 'The owner switched this link off.' }),
    ).toBe('The owner switched this link off.')
  })

  it('shows the server message for a request that changed', () => {
    expect(
      errorText({
        error: 'request_changed',
        message: 'This request changed. Reload and try again.',
      }),
    ).toBe('This request changed. Reload and try again.')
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
      expect(errorText({ error, message: 'Google Web Risk lists this address as unsafe.' })).toBe(
        'Google Web Risk lists this address as unsafe.',
      )
    }
    expect(errorText({ error: 'link_refused' })).toBe('Something went wrong.')
  })
})

describe('errorText messages', () => {
  it('shows server messages for edit_cooldown and cannot_invite', () => {
    const cooldown = 'You can change this destination again after 2026-12-04T10:00:00.000Z.'
    expect(errorText({ error: 'edit_cooldown', message: cooldown })).toBe(cooldown)
    expect(errorText({ error: 'cannot_invite', message: "We can't invite this address." })).toBe(
      "We can't invite this address.",
    )
  })
})

describe('formatDate', () => {
  it('uses the given zone across midnight UTC', () => {
    expect(formatDate('2026-09-03T21:30:00Z', 'Asia/Dubai')).toBe('4 Sep 2026')
    expect(formatDate('2026-09-03T19:30:00Z', 'Asia/Dubai')).toBe('3 Sep 2026')
    expect(formatDate('2026-12-03T10:00:00Z', 'Asia/Dubai')).toBe('3 Dec 2026')
  })
})

describe('longDate', () => {
  it('writes the date in the browser zone with the full month name', () => {
    expect(longDate(new Date(2027, 0, 3))).toBe('3 January 2027')
    expect(longDate(new Date(2026, 11, 31, 23, 30))).toBe('31 December 2026')
  })
})

describe('formatDateTime', () => {
  it('adds a 24 hour time and the zone name', () => {
    const text = formatDateTime('2026-09-03T21:30:00Z', 'Asia/Dubai')
    expect(text).toMatch(/^4 Sep 2026, 01:30 \S+$/)
  })
})

describe('countText', () => {
  it('pluralises', () => {
    expect(countText(1, 'entry', 'entries')).toBe('Showing 1 entry')
    expect(countText(2, 'entry', 'entries')).toBe('Showing 2 entries')
  })
})
