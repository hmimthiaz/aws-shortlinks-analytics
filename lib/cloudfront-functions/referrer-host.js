// CloudFront Function (viewer request, JS runtime 2.0) on the redirect distribution.
// Logs only the referrer's host into the access-log field viewer-request-log-data,
// so the full referrer URL (path and query can hold personal data) is never stored.
import cf from 'cloudfront'

function handler(event) {
  var request = event.request
  var referer = request.headers['referer']
  var host = '-'
  if (referer && referer.value) {
    var match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@\/?#]*@)?([^:\/?#]+)/i.exec(referer.value)
    if (match) {
      var candidate = match[1].toLowerCase()
      if (/^[a-z0-9.-]{1,253}$/.test(candidate)) host = candidate
    }
  }
  cf.logCustomData(host)
  return request
}
