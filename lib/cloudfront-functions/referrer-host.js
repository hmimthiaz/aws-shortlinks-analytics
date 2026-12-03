// CloudFront Function (viewer request, JS runtime 2.0) on the redirect distribution.
// Sends www.<domain> to the bare domain (301) before anything else.
// Logs only the referrer's host into the access-log field viewer-request-log-data,
// so the full referrer URL (path and query can hold personal data) is never stored.
// IP-literal hosts are logged as - so no IP address is stored.
import cf from 'cloudfront'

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

function handler(event) {
  var request = event.request
  var redirect = wwwRedirect(request)
  if (redirect) return redirect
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
