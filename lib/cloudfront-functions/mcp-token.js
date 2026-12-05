// CloudFront Function (viewer request, JS runtime 2.0) on /mcp of the MCP distribution.
// Answers 401 at the edge to a request without a valid access token, so junk never reaches
// the Lambda. A token is an HS256 JWT <header>.<payload>.<sig>: header is the one constant,
// sig is the base64url HMAC-SHA256 of <header>.<payload> with the key read from the
// KeyValueStore, payload is base64url JSON with aud and exp.
// A missing key fails closed (401). The Lambda still checks everything, grant included.
import cf from 'cloudfront'
import crypto from 'crypto'

// Base64url of {"alg":"HS256","typ":"at+jwt"}; any other header is refused.
var HEADER = 'eyJhbGciOiJIUzI1NiIsInR5cCI6ImF0K2p3dCJ9'
var AUDIENCE = '__AUDIENCE__'
var METADATA = '__METADATA__'
var kvs = cf.kvs()

function unauthorized() {
  return {
    statusCode: 401,
    statusDescription: 'Unauthorized',
    headers: {
      'www-authenticate': { value: 'Bearer resource_metadata="' + METADATA + '"' },
      'content-type': { value: 'application/json' },
      'cache-control': { value: 'no-store' },
    },
    body: { encoding: 'text', data: '{"error":"invalid_token"}' },
  }
}

// Constant-time comparison, so the signature check leaks no timing.
function constantTimeEquals(a, b) {
  if (a.length !== b.length) return false
  var diff = 0
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function claimsValid(payload) {
  var claims
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch (e) {
    return false
  }
  if (!claims || claims.aud !== AUDIENCE) return false
  return typeof claims.exp === 'number' && claims.exp * 1000 > Date.now()
}

async function handler(event) {
  var request = event.request
  var header = request.headers.authorization
  var match =
    header &&
    /^Bearer +([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{20,4096})\.([A-Za-z0-9_-]{43})$/i.exec(header.value)
  if (!match || match[1] !== HEADER) return unauthorized()
  var key
  try {
    key = await kvs.get('token-key')
  } catch (e) {
    return unauthorized()
  }
  if (!key) return unauthorized()
  var signed = match[1] + '.' + match[2]
  var signature = crypto.createHmac('sha256', key).update(signed).digest('base64url')
  if (!constantTimeEquals(signature, match[3])) return unauthorized()
  if (!claimsValid(match[2])) return unauthorized()
  return request
}
