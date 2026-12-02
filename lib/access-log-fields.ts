export interface AccessLogField {
  readonly field: string
  readonly column: string
}

export const ACCESS_LOG_FIELDS: readonly AccessLogField[] = [
  { field: 'timestamp(ms)', column: 'ts_ms' },
  { field: 'x-edge-request-id', column: 'request_id' },
  { field: 'cs-method', column: 'method' },
  { field: 'cs-uri-stem', column: 'uri_stem' },
  { field: 'sc-status', column: 'status' },
  { field: 'c-country', column: 'country' },
  { field: 'cs(User-Agent)', column: 'user_agent' },
  { field: 'viewer-request-log-data', column: 'referrer_host' },
  { field: 'x-edge-result-type', column: 'edge_result_type' },
  { field: 'cache-behavior-path-pattern', column: 'behavior' },
]

export const EXCLUDED_LOG_FIELDS: readonly string[] = [
  'c-ip',
  'x-forwarded-for',
  'c-port',
  'cs-uri-query',
  'cs(Cookie)',
  'cs(Referer)',
  'asn',
]

export function accessLogRecordFields(): string[] {
  return ACCESS_LOG_FIELDS.map((f) => f.field)
}

export function accessLogColumnMappings(): Record<string, string> {
  return Object.fromEntries(ACCESS_LOG_FIELDS.map((f) => [f.column, f.field.toLowerCase()]))
}

export function accessLogColumns(): { name: string; type: string }[] {
  return ACCESS_LOG_FIELDS.map((f) => ({ name: f.column, type: 'string' }))
}
