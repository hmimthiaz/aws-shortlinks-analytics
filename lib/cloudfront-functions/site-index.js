// CloudFront Function (viewer request, JS runtime 2.0) on the /site/* behavior.
// Maps directory paths to their index.html, since the S3 origin has no index documents.
function handler(event) {
  var request = event.request
  if (request.uri.slice(-1) === '/') {
    request.uri += 'index.html'
  }
  return request
}
