// CloudFront Function (viewer request, JS runtime 2.0) on the redirect distribution.
// Sends www.<domain> to the bare domain (301) before anything else.
// Rewrites a page request whose Accept lists text/markdown (q>0) to that page's .md URL,
// so the cache key stays the URI and HTML and Markdown copies never mix.
// Logs only the referrer's host into the access-log field viewer-request-log-data,
// so the full referrer URL (path and query can hold personal data) is never stored.
// IP-literal hosts are logged as - so no IP address is stored.
import cf from 'cloudfront'

// Replaced at synth with the page path -> Markdown path map (lib/referrer-function.ts).
var MARKDOWN_PATHS = {}
var ACCEPT_PART_BUDGET = 20

function encodePart(text) {
  var plain = text.replace(/\+/g, ' ')
  try {
    plain = decodeURIComponent(plain)
  } catch (e) {
    // A stray % is kept as typed and encoded below.
  }
  return encodeURIComponent(plain)
}

function wwwRedirect(request) {
  var host = request.headers.host && request.headers.host.value.toLowerCase()
  if (!host || host.indexOf('www.') !== 0) return null
  var pairs = []
  var query = request.querystring || {}
  Object.keys(query).forEach(function (key) {
    var entry = query[key]
    var values = entry.multiValue ? entry.multiValue : [entry]
    values.forEach(function (item) {
      pairs.push(encodePart(key) + '=' + encodePart(item.value))
    })
  })
  var search = pairs.length > 0 ? '?' + pairs.join('&') : ''
  return {
    statusCode: 301,
    statusDescription: 'Moved Permanently',
    headers: {
      location: { value: 'https://' + host.slice(4) + request.uri + search },
      'cache-control': { value: 'max-age=3600' },
    },
  }
}

function acceptValues(header) {
  if (!header) return []
  return header.multiValue ? header.multiValue : [header]
}

function partWantsMarkdown(part) {
  var params = part.split(';')
  if (params[0].trim().toLowerCase() !== 'text/markdown') return false
  var q = 1
  for (var i = 1; i < params.length; i++) {
    var param = params[i].trim().toLowerCase()
    if (param.indexOf('q=') === 0) {
      q = Number(param.slice(2))
      if (isNaN(q)) q = 0
    }
  }
  return q > 0
}

function wantsMarkdown(values) {
  var left = ACCEPT_PART_BUDGET
  for (var i = 0; i < values.length && left > 0; i++) {
    var parts = String(values[i].value || '').split(',', left)
    left -= parts.length
    for (var j = 0; j < parts.length; j++) {
      if (partWantsMarkdown(parts[j])) return true
    }
  }
  return false
}

function handler(event) {
  var request = event.request
  var redirect = wwwRedirect(request)
  if (redirect) return redirect
  if (
    Object.prototype.hasOwnProperty.call(MARKDOWN_PATHS, request.uri) &&
    wantsMarkdown(acceptValues(request.headers.accept))
  ) {
    request.uri = MARKDOWN_PATHS[request.uri]
  }
  var referer = request.headers['referer']
  var host = '-'
  if (referer && referer.value) {
    var match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@\/?#]*@)?([^:\/?#]+)/i.exec(referer.value)
    if (match) {
      var candidate = match[1].toLowerCase()
      var ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(candidate)
      if (!ipv4 && /^[a-z0-9.-]{1,253}$/.test(candidate)) host = candidate
    }
  }
  cf.logCustomData(host)
  return request
}
