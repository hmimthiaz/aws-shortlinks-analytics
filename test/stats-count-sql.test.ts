import { describe, expect, it } from 'vitest'

import {
  BOT_PATTERN,
  buildCountSql,
  type CountQuery,
  DESKTOP_PATTERN,
  MOBILE_PATTERN,
  TABLET_PATTERN,
} from '../functions/stats/count-sql.js'

const q: CountQuery = {
  database: 'shortlinks_example_com',
  table: 'redirect_access',
  startMs: 1796068800000,
  endMs: 1796155200000,
  dtFrom: '2026-11-30-19',
  dtTo: '2026-12-01-22',
}

const matches = (pattern: string, ua: string): boolean => new RegExp(pattern).test(ua.toLowerCase())

function device(ua: string): string {
  if (matches(TABLET_PATTERN, ua) || (matches('android', ua) && !matches('mobile', ua))) {
    return 'tablet'
  }
  if (matches(MOBILE_PATTERN, ua)) return 'mobile'
  if (matches(DESKTOP_PATTERN, ua)) return 'desktop'
  return 'other'
}

const BROWSERS: Array<[string, string]> = [
  [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    'mobile',
  ],
  [
    'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    'tablet',
  ],
  [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [Pinterest/iOS]',
    'mobile',
  ],
  [
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 [Pinterest/Android]',
    'mobile',
  ],
  [
    'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'tablet',
  ],
  [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'desktop',
  ],
  [
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
    'desktop',
  ],
  ['SomeTV/1.0', 'other'],
]

const BOTS = [
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'facebookexternalhit/1.1',
  'LinkedInBot/1.0',
  'Slackbot-LinkExpanding 1.0',
  'WhatsApp/2.23.20.0',
  'Twitterbot/1.0',
  'TelegramBot (like TwitterBot)',
  'Discordbot/2.0',
  'Pinterest/0.2 (+https://www.pinterest.com/)',
  'curl/8.5.0',
  'Wget/1.21.4',
  'python-requests/2.31.0',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/126.0.0.0 Safari/537.36',
  '',
  '-',
]

const occurrences = (sql: string, text: string): number => sql.split(text).length - 1

describe('buildCountSql', () => {
  const sql = buildCountSql(q)

  it.each([
    'FROM "shortlinks_example_com"."redirect_access"',
    "dt BETWEEN '2026-11-30-19' AND '2026-12-01-22'",
    "status = '302'",
    'GROUP BY request_id',
    'try_cast(ts_ms AS bigint) >= 1796068800000',
    'try_cast(ts_ms AS bigint) < 1796155200000',
    'lower(substr(uri_stem, 2))',
    'try(url_decode(user_agent))',
    "method = 'HEAD'",
    'length(code) BETWEEN 3 AND 50',
    "regexp_like(code, '^[a-z0-9]+([-_][a-z0-9]+)*$')",
    'GROUP BY GROUPING SETS ((code, kind), (code, kind, country), (code, kind, referrer), (code, kind, device))',
    'grouping(country, referrer, device) AS g',
    "WHERE g = 7 OR kind = 'clicks'",
    'row_number() OVER (PARTITION BY code, dim ORDER BY n DESC, key) AS pos',
  ])('contains %s', (text) => {
    expect(sql).toContain(text)
  })

  it('scans the table once and references each CTE once', () => {
    expect(sql.split('"redirect_access"')).toHaveLength(2)
    expect(sql).not.toContain('UNION')
    for (const from of ['FROM hits', 'FROM coded', 'FROM grouped', 'FROM labeled', 'FROM ranked']) {
      expect(occurrences(sql, from)).toBe(1)
    }
  })

  it('balances quotes, has no semicolon and ends with the outer GROUP BY', () => {
    expect(occurrences(sql, "'") % 2).toBe(0)
    expect(sql).not.toContain(';')
    expect(
      sql.trimEnd().endsWith("GROUP BY code, dim, CASE WHEN pos <= 20 THEN key ELSE 'other' END"),
    ).toBe(true)
  })

  it.each<[string, Partial<CountQuery>]>([
    ['dtFrom', { dtFrom: "2026-11-30-19' OR '1'='1" }],
    ['dtTo', { dtTo: '2026-11-30-18' }],
    ['database', { database: 'x"; DROP' }],
    ['table', { table: 'Redirect' }],
    ['startMs', { startMs: 1.5 }],
    ['endMs', { endMs: q.startMs }],
    ['startMs', { startMs: Number.NaN }],
  ])('rejects an invalid %s', (field, override) => {
    expect(() => buildCountSql({ ...q, ...override })).toThrow(`Invalid count query: ${field}`)
  })
})

describe('classification patterns', () => {
  it('contain no single quote', () => {
    for (const pattern of [BOT_PATTERN, TABLET_PATTERN, MOBILE_PATTERN, DESKTOP_PATTERN]) {
      expect(pattern).not.toContain("'")
    }
  })

  it.each(BOTS)('BOT_PATTERN matches %j', (ua) => {
    expect(matches(BOT_PATTERN, ua)).toBe(true)
  })

  it.each(BROWSERS)('BOT_PATTERN does not match %s', (ua) => {
    expect(matches(BOT_PATTERN, ua)).toBe(false)
  })

  it.each(BROWSERS)('classifies %s as %s', (ua, expected) => {
    expect(device(ua)).toBe(expected)
  })
})
