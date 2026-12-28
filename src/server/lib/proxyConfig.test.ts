import { afterEach, describe, expect, it } from 'bun:test'

import { getPublicOrigin, getTrustedProxyHops } from './proxyConfig'

afterEach(() => {
  delete process.env.PUBLIC_ORIGIN
  delete process.env.TRUST_PROXY
})

describe('getPublicOrigin', () => {
  it('returns null when unset', () => {
    expect(getPublicOrigin()).toBeNull()
  })

  it('normalizes the value to a bare origin', () => {
    process.env.PUBLIC_ORIGIN = 'https://App.Example.com:443/'

    expect(getPublicOrigin()).toBe('https://app.example.com')
  })

  it('throws on a value that is not an http(s) origin', () => {
    for (const value of ['app.example.com', 'localhost:3000']) {
      process.env.PUBLIC_ORIGIN = value

      expect(() => getPublicOrigin()).toThrow('PUBLIC_ORIGIN')
    }
  })
})

describe('getTrustedProxyHops', () => {
  it('defaults to 0', () => {
    expect(getTrustedProxyHops()).toBe(0)
  })

  it('reads the number of proxies', () => {
    process.env.TRUST_PROXY = '2'

    expect(getTrustedProxyHops()).toBe(2)
  })

  it('throws on a non-numeric value', () => {
    process.env.TRUST_PROXY = 'true'

    expect(() => getTrustedProxyHops()).toThrow('TRUST_PROXY')
  })
})
