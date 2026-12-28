import { getPublicOrigin } from './proxyConfig'

// Defense-in-depth on top of the session cookie's SameSite=Lax attribute
// (which already excludes the cookie from cross-site POST/PUT requests in
// modern browsers): reject a mutating request outright if the browser tells
// us, via Origin or Sec-Fetch-Site, that it did not originate same-site.
// Requests carrying neither header (non-browser clients, and this app's own
// test requests) are allowed through — there's no CSRF signal to check.
// PUBLIC_ORIGIN, when set, replaces the request URL's origin as the expected one.
export function isTrustedOrigin(req: Request): boolean {
  const origin = req.headers.get('origin')
  if (origin !== null) {
    return origin === (getPublicOrigin() ?? new URL(req.url).origin)
  }

  const fetchSite = req.headers.get('sec-fetch-site')
  if (fetchSite !== null) {
    return fetchSite === 'same-origin' || fetchSite === 'none'
  }

  return true
}

/**
 * A cross-site HTML form can only send `application/x-www-form-urlencoded`,
 * `multipart/form-data` or `text/plain` without a CORS preflight — and
 * `req.json()` happily parses a `text/plain` body crafted to look like JSON.
 * Requiring `application/json` closes that path even for a browser that sends
 * no Origin/Sec-Fetch-Site signal.
 */
export function isJsonRequest(req: Request): boolean {
  const contentType = req.headers.get('content-type')
  if (contentType === null) return false

  return contentType.split(';')[0]!.trim().toLowerCase() === 'application/json'
}

/**
 * The CSRF gate for every mutating endpoint that takes a JSON body: returns
 * the error response to send, or `null` if the request may proceed. Run it
 * before any other work (session lookup, rate-limit consumption) so a
 * cross-site request can't even burn the victim's rate-limit budget.
 */
export function rejectCrossSiteJsonRequest(req: Request): Response | null {
  if (!isTrustedOrigin(req)) {
    return Response.json({ error: 'Forbidden' }, { status: 403 })
  }

  if (!isJsonRequest(req)) {
    return Response.json({ error: 'Content-Type must be application/json' }, { status: 415 })
  }

  return null
}
