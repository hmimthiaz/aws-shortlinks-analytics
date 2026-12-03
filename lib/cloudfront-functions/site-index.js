// CloudFront Function (viewer request, JS runtime 2.0) on the /site/* behavior.
// Sends www.<domain> to the bare domain (301) before anything else.
// Maps directory paths to their index.html, since the S3 origin has no index documents.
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
  if (request.uri.slice(-1) === '/') {
    request.uri += 'index.html'
  }
  return request
}
