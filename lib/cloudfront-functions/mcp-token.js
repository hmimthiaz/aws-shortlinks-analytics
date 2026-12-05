// CloudFront Function (viewer request, JS runtime 2.0) on /mcp of the MCP distribution.
// Answers 401 at the edge to a request without a valid access token, so junk never reaches
// the Lambda. A token is <payload>.<sig>: sig is the base64url HMAC-SHA256 of the payload
// with the key read from the KeyValueStore, payload is base64url JSON with aud and exp.
// A missing key fails closed (401). The Lambda still checks everything, grant included.
import cf from 'cloudfront'
import crypto from 'crypto'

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
    header && /^Bearer +([A-Za-z0-9_-]{20,1024})\.([A-Za-z0-9_-]{43})$/i.exec(header.value)
  if (!match) return unauthorized()
  var key
  try {
    key = await kvs.get('token-key')
  } catch (e) {
    return unauthorized()
  }
  if (!key) return unauthorized()
  var signature = crypto.createHmac('sha256', key).update(match[1]).digest('base64url')
  if (signature !== match[2]) return unauthorized()
  if (!claimsValid(match[1])) return unauthorized()
  return request
}
