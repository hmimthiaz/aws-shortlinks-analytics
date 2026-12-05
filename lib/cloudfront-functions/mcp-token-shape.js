// CloudFront Function (viewer request, JS runtime 2.0) on /mcp of the MCP distribution,
// for the Free plan, which has no KeyValueStore. Answers 401 at the edge to a request whose
// token has the wrong shape, the wrong aud or a past exp. It cannot check the signature:
// the Lambda does that, grant included.

var AUDIENCE = '__AUDIENCE__'
var METADATA = '__METADATA__'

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

function handler(event) {
  var request = event.request
  var header = request.headers.authorization
  var match =
    header && /^Bearer +([A-Za-z0-9_-]{20,1024})\.([A-Za-z0-9_-]{43})$/i.exec(header.value)
  if (!match) return unauthorized()
  if (!claimsValid(match[1])) return unauthorized()
  return request
}
