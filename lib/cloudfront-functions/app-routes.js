// CloudFront Function (viewer request, JS runtime 2.0) on the app site's default behavior.
// Serves the app page for /connect; the query string is left as it came.
function handler(event) {
  var request = event.request
  if (request.uri === '/connect') request.uri = '/index.html'
  return request
}
