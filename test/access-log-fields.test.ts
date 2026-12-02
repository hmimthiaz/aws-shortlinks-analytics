import { describe, expect, it } from 'vitest'
import {
  ACCESS_LOG_FIELDS,
  EXCLUDED_LOG_FIELDS,
  accessLogColumnMappings,
  accessLogColumns,
  accessLogRecordFields,
} from '../lib/access-log-fields.js'

describe('access log fields', () => {
  it('lists the ten fields in table order', () => {
    expect(accessLogRecordFields()).toEqual([
      'timestamp(ms)',
      'x-edge-request-id',
      'cs-method',
      'cs-uri-stem',
      'sc-status',
      'c-country',
      'cs(User-Agent)',
      'viewer-request-log-data',
      'x-edge-result-type',
      'cache-behavior-path-pattern',
    ])
  })

  it('never delivers excluded fields', () => {
    for (const field of accessLogRecordFields()) {
      expect(EXCLUDED_LOG_FIELDS).not.toContain(field)
    }
    for (const excluded of [
      'c-ip',
      'x-forwarded-for',
      'cs-uri-query',
      'cs(Cookie)',
      'cs(Referer)',
    ]) {
      expect(EXCLUDED_LOG_FIELDS).toContain(excluded)
    }
  })

  it('has valid unique columns and unique fields', () => {
    const columns = ACCESS_LOG_FIELDS.map((f) => f.column)
    for (const column of columns) expect(column).toMatch(/^[a-z_]+$/)
    expect(new Set(columns).size).toBe(columns.length)
    const fields = ACCESS_LOG_FIELDS.map((f) => f.field)
    expect(new Set(fields).size).toBe(fields.length)
  })

  it('maps columns to lowercased field names', () => {
    const mappings = accessLogColumnMappings()
    expect(mappings.user_agent).toBe('cs(user-agent)')
    expect(mappings.referrer_host).toBe('viewer-request-log-data')
    expect(Object.keys(mappings)).toEqual(ACCESS_LOG_FIELDS.map((f) => f.column))
    expect(Object.keys(mappings)).toHaveLength(10)
  })

  it('builds string glue columns in table order', () => {
    const columns = accessLogColumns()
    expect(columns).toHaveLength(10)
    expect(columns.every((c) => c.type === 'string')).toBe(true)
    expect(columns.map((c) => c.name)).toEqual(ACCESS_LOG_FIELDS.map((f) => f.column))
  })
})
