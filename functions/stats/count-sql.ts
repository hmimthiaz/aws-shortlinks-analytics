import { TOP_KEYS } from '../../src/shared/day-totals.js'
import { CODE_PATTERN, MAX_CODE_LENGTH, MIN_CODE_LENGTH } from '../../src/shared/link-code.js'

export interface CountQuery {
  database: string
  table: string
  startMs: number
  endMs: number
  dtFrom: string
  dtTo: string
}

export const BOT_PATTERN = [
  'bot',
  'crawl',
  'spider',
  'slurp',
  'preview',
  'facebookexternalhit',
  'facebookcatalog',
  'whatsapp',
  'slack-imgproxy',
  'pinterestbot',
  'pinterest/0\\.',
  'embedly',
  'iframely',
  'mastodon',
  'inspectiontool',
  'lighthouse',
  'headless',
  'phantomjs',
  'puppeteer',
  'playwright',
  'selenium',
  'curl/',
  'wget/',
  'python-',
  'aiohttp',
  'httpx',
  'go-http-client',
  'java/',
  'okhttp',
  'axios',
  'node-fetch',
  'undici',
  'libwww-perl',
  '^$',
  '^-$',
].join('|')

export const TABLET_PATTERN = ['ipad', 'tablet', 'kindle', 'silk/', 'playbook'].join('|')

export const MOBILE_PATTERN = [
  'mobi',
  'iphone',
  'ipod',
  'android',
  'blackberry',
  'opera mini',
  'windows phone',
].join('|')

export const DESKTOP_PATTERN = ['windows nt', 'macintosh', 'mac os x', 'x11', 'linux', 'cros'].join(
  '|',
)

const IDENTIFIER = /^[a-z0-9_]+$/
const DT_HOUR = /^\d{4}-\d{2}-\d{2}-\d{2}$/

function invalid(field: string): Error {
  return new Error(`Invalid count query: ${field}`)
}

function validate(q: CountQuery): void {
  if (!IDENTIFIER.test(q.database)) throw invalid('database')
  if (!IDENTIFIER.test(q.table)) throw invalid('table')
  if (!DT_HOUR.test(q.dtFrom)) throw invalid('dtFrom')
  if (!DT_HOUR.test(q.dtTo) || q.dtFrom > q.dtTo) throw invalid('dtTo')
  if (!Number.isSafeInteger(q.startMs)) throw invalid('startMs')
  if (!Number.isSafeInteger(q.endMs) || q.startMs >= q.endMs) throw invalid('endMs')
}

export function buildCountSql(q: CountQuery): string {
  validate(q)
  return `WITH hits AS (
  SELECT request_id, arbitrary(method) AS method, arbitrary(lower(substr(uri_stem, 2))) AS code,
    arbitrary(coalesce(country, '-')) AS country, arbitrary(coalesce(referrer_host, '-')) AS referrer,
    arbitrary(lower(coalesce(try(url_decode(user_agent)), user_agent, ''))) AS ua
  FROM "${q.database}"."${q.table}"
  WHERE dt BETWEEN '${q.dtFrom}' AND '${q.dtTo}' AND status = '302' AND method IN ('GET', 'HEAD')
    AND try_cast(ts_ms AS bigint) >= ${q.startMs} AND try_cast(ts_ms AS bigint) < ${q.endMs}
  GROUP BY request_id
),
coded AS (
  SELECT code, country, referrer,
    CASE WHEN method = 'HEAD' OR regexp_like(ua, '${BOT_PATTERN}') THEN 'bots' ELSE 'clicks' END AS kind,
    CASE WHEN regexp_like(ua, '${TABLET_PATTERN}') OR (regexp_like(ua, 'android') AND NOT regexp_like(ua, 'mobile')) THEN 'tablet'
      WHEN regexp_like(ua, '${MOBILE_PATTERN}') THEN 'mobile' WHEN regexp_like(ua, '${DESKTOP_PATTERN}') THEN 'desktop'
      ELSE 'other' END AS device
  FROM hits
  WHERE length(code) BETWEEN ${MIN_CODE_LENGTH} AND ${MAX_CODE_LENGTH} AND regexp_like(code, '${CODE_PATTERN.source}')
),
grouped AS (
  SELECT code, kind, country, referrer, device, count(*) AS n, grouping(country, referrer, device) AS g
  FROM coded
  GROUP BY GROUPING SETS ((code, kind), (code, kind, country), (code, kind, referrer), (code, kind, device))
),
labeled AS (
  SELECT code, n,
    CASE g WHEN 7 THEN kind WHEN 3 THEN 'countries' WHEN 5 THEN 'referrers' ELSE 'devices' END AS dim,
    CASE g WHEN 7 THEN '' WHEN 3 THEN country WHEN 5 THEN referrer ELSE device END AS key
  FROM grouped WHERE g = 7 OR kind = 'clicks'
),
ranked AS (
  SELECT code, dim, key, n, row_number() OVER (PARTITION BY code, dim ORDER BY n DESC, key) AS pos FROM labeled
)
SELECT code, dim, CASE WHEN pos <= ${TOP_KEYS} THEN key ELSE 'other' END AS key, sum(n) AS n
FROM ranked
GROUP BY code, dim, CASE WHEN pos <= ${TOP_KEYS} THEN key ELSE 'other' END`
}
