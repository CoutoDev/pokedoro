import { afterEach, describe, expect, it } from 'bun:test'

import { isJsonRequest, isTrustedOrigin, rejectCrossSiteJsonRequest } from './csrf'

/**
 * happy-dom's `Request` (registered globally for DOM tests) strips `Origin`
 * and `Sec-Fetch-Site` when passed via the constructor's `headers` init, as
 * both are forbidden request-header names per the Fetch spec. Appending them
 * to `req.headers` after construction isn't guarded, so this is the only way
 * to simulate a browser-set header in this environment.
 */
function request(headers: Record<string, string> = {}) {
  const req = new Request('http://localhost/api/whatever', { method: 'POST' })
  for (const [key, value] of Object.entries(headers)) {
    req.headers.append(key, value)
  }

  return req
}

describe('isTrustedOrigin', () => {
  it('returns true when the Origin header matches the request origin', () => {
    expect(isTrustedOrigin(request({ origin: 'http://localhost' }))).toBe(true)
  })

  it('returns false when the Origin header does not match the request origin', () => {
    expect(isTrustedOrigin(request({ origin: 'https://evil.example.com' }))).toBe(false)
  })

  it('returns true when Origin is absent and Sec-Fetch-Site is same-origin', () => {
    expect(isTrustedOrigin(request({ 'sec-fetch-site': 'same-origin' }))).toBe(true)
  })

  it('returns true when Origin is absent and Sec-Fetch-Site is none', () => {
    expect(isTrustedOrigin(request({ 'sec-fetch-site': 'none' }))).toBe(true)
  })

  it('returns false when Origin is absent and Sec-Fetch-Site is cross-site', () => {
    expect(isTrustedOrigin(request({ 'sec-fetch-site': 'cross-site' }))).toBe(false)
  })

  it('returns true when neither header is present', () => {
    expect(isTrustedOrigin(request())).toBe(true)
  })
})

describe('isTrustedOrigin with PUBLIC_ORIGIN', () => {
  afterEach(() => {
    delete process.env.PUBLIC_ORIGIN
  })

  it('accepts the public origin even though the request URL is plain http', () => {
    process.env.PUBLIC_ORIGIN = 'https://app.example.com'

    expect(isTrustedOrigin(request({ origin: 'https://app.example.com' }))).toBe(true)
  })

  it('rejects any other origin, including the request URL one', () => {
    process.env.PUBLIC_ORIGIN = 'https://app.example.com'

    expect(isTrustedOrigin(request({ origin: 'https://evil.example.com' }))).toBe(false)
    expect(isTrustedOrigin(request({ origin: 'http://app.example.com' }))).toBe(false)
    expect(isTrustedOrigin(request({ origin: 'http://localhost' }))).toBe(false)
  })
})

describe('isJsonRequest', () => {
  it('accepts application/json, with or without parameters and in any case', () => {
    expect(isJsonRequest(request({ 'content-type': 'application/json' }))).toBe(true)
    expect(isJsonRequest(request({ 'content-type': 'Application/JSON; charset=utf-8' }))).toBe(true)
  })

  it('rejects the content types a cross-site form can send without a preflight', () => {
    expect(isJsonRequest(request({ 'content-type': 'text/plain' }))).toBe(false)
    expect(isJsonRequest(request({ 'content-type': 'application/x-www-form-urlencoded' }))).toBe(false)
    expect(isJsonRequest(request({ 'content-type': 'multipart/form-data; boundary=x' }))).toBe(false)
  })

  it('rejects a request with no Content-Type', () => {
    expect(isJsonRequest(request())).toBe(false)
  })
})

describe('rejectCrossSiteJsonRequest', () => {
  it('returns null for a same-origin JSON request', () => {
    expect(rejectCrossSiteJsonRequest(request({ origin: 'http://localhost', 'content-type': 'application/json' }))).toBeNull()
  })

  it('returns 403 for a cross-origin request, even with a JSON Content-Type', async () => {
    const res = rejectCrossSiteJsonRequest(request({ origin: 'https://evil.example.com', 'content-type': 'application/json' }))

    expect(res?.status).toBe(403)
    expect(await res?.json()).toEqual({ error: 'Forbidden' })
  })

  it('returns 415 for a non-JSON Content-Type', async () => {
    const res = rejectCrossSiteJsonRequest(request({ 'content-type': 'text/plain' }))

    expect(res?.status).toBe(415)
    expect(await res?.json()).toEqual({ error: 'Content-Type must be application/json' })
  })
})
