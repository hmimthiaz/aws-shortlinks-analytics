// CloudFront Function (viewer request, JS runtime 2.0) on /mcp of the MCP distribution,
// for the Free plan, which has no KeyValueStore. Answers 401 at the edge to a request whose
// JWT has a header other than the one constant, the wrong shape, the wrong aud or a past exp.
// It cannot check the signature: the Lambda does that, grant included.

// Base64url of {"alg":"HS256","typ":"at+jwt"}; any other header is refused.
var HEADER = 'eyJhbGciOiJIUzI1NiIsInR5cCI6ImF0K2p3dCJ9'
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
    header &&
    /^Bearer +([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{20,4096})\.([A-Za-z0-9_-]{43})$/i.exec(header.value)
  if (!match || match[1] !== HEADER) return unauthorized()
  if (!claimsValid(match[2])) return unauthorized()
  return request
}
