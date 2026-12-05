import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'
import { escapeHtml } from '../../src/shared/escape-html.js'
import { json } from '../app/http.js'

export type McpResult = APIGatewayProxyStructuredResultV2

const MAX_FORM_BYTES = 8192

const HTML_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
}

export function oauthError(status: number, error: string, description?: string): McpResult {
  return json(
    status,
    description === undefined ? { error } : { error, error_description: description },
  )
}

export function htmlError(status: number, title: string, text: string): McpResult {
  const safeTitle = escapeHtml(title)
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safeTitle}</title></head><body><h1>${safeTitle}</h1><p>${escapeHtml(text)}</p></body></html>`
  return { statusCode: status, headers: { ...HTML_HEADERS }, body }
}

export function readForm(event: APIGatewayProxyEventV2): URLSearchParams | undefined {
  if (!event.body) return new URLSearchParams()
  const text = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body
  if (Buffer.byteLength(text, 'utf8') > MAX_FORM_BYTES) return undefined
  const form = new URLSearchParams(text)
  const keys = [...form.keys()]
  return new Set(keys).size === keys.length ? form : undefined
}
