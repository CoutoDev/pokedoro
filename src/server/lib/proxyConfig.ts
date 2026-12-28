// Deployment settings for running behind a reverse proxy. Both are optional:
// unset, the server trusts only what it sees on its own socket.

/**
 * The origin browsers use to reach the app (e.g. `https://app.example.com`).
 * Needed behind a TLS-terminating proxy, where `req.url` says `http://`.
 */
export function getPublicOrigin(): string | null {
  const value = process.env.PUBLIC_ORIGIN?.trim()
  if (!value) return null

  const url = URL.parse(value)
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new Error(`PUBLIC_ORIGIN must be an http(s) origin such as https://app.example.com, got "${value}"`)
  }

  return url.origin
}

/**
 * How many reverse proxies sit in front of the server, each appending to
 * X-Forwarded-For. 0 (the default) means the header is ignored.
 */
export function getTrustedProxyHops(): number {
  const value = process.env.TRUST_PROXY?.trim()
  if (!value) return 0

  if (!/^\d+$/.test(value)) {
    throw new Error(`TRUST_PROXY must be the number of proxies in front of the server (e.g. 1), got "${value}"`)
  }

  return Number(value)
}
