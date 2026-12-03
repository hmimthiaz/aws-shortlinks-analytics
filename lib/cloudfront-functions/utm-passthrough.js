// CloudFront Function (viewer response, JS runtime 2.0) on the redirect distribution.
// Adds the visitor's utm_* tags to a short link's redirect after the cache lookup, so a
// cached redirect never carries one visitor's tags to the next. Only plain-text values pass;
// signed destinations and tags the destination already sets are left alone.
var TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']
var SIGNATURES = ['x-amz-signature', 'x-goog-signature', 'signature', 'sig']
var PLAIN = /^[A-Za-z0-9 ._~:-]{1,100}$/

function plainValue(raw) {
  var text = raw.replace(/\+/g, ' ')
  try {
    text = decodeURIComponent(text)
  } catch (e) {
    return null
  }
  return PLAIN.test(text) ? text : null
}

function queryKeys(query) {
  return query.split('&').map(function (pair) {
    var key = pair.split('=')[0]
    try {
      key = decodeURIComponent(key)
    } catch (e) {
      // Compared as typed when it does not decode.
    }
    return key.toLowerCase()
  })
}

function handler(event) {
  var response = event.response
  var location = response.headers.location
  if (response.statusCode !== 302 || !location) return response

  var hash = location.value.indexOf('#')
  var base = hash === -1 ? location.value : location.value.slice(0, hash)
  var fragment = hash === -1 ? '' : location.value.slice(hash)
  var mark = base.indexOf('?')
  var existing = mark === -1 ? [] : queryKeys(base.slice(mark + 1))
  if (
    SIGNATURES.some(function (key) {
      return existing.indexOf(key) !== -1
    })
  ) {
    return response
  }

  var query = event.request.querystring
  var pairs = []
  TAGS.forEach(function (tag) {
    var entry = query[tag]
    if (!entry || existing.indexOf(tag) !== -1) return
    var value = plainValue(entry.multiValue ? entry.multiValue[0].value : entry.value)
    if (value !== null) pairs.push(tag + '=' + encodeURIComponent(value))
  })
  if (pairs.length === 0) return response

  location.value = base + (mark === -1 ? '?' : '&') + pairs.join('&') + fragment
  return response
}
