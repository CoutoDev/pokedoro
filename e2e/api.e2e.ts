import type { APIRequestContext } from '@playwright/test'

import { BASE_URL } from './support/env'
import { control, expect, test } from './support/fixtures'

// HTTP contract of the JSON API against the real server: authorization,
// CSRF origin checks, validation, idempotency. Browser-less; desktop project only.

const auth = (token: string, extra: Record<string, string> = {}) => ({ cookie: `pokedoro_session=${token}`, ...extra })
const FOREIGN = { origin: 'https://evil.example' }

const cycle = (overrides: Record<string, unknown> = {}) => ({
  cycleId: crypto.randomUUID(),
  phase: 'FOCUS',
  focusDuration: 1500,
  shortBreakDuration: 300,
  longBreakDuration: 900,
  ...overrides,
})

const timerState = {
  id: 'state-1', phase: 'SHORT_BREAK', status: 'PAUSED', focusDuration: 1500, shortBreakDuration: 300,
  longBreakDuration: 900, sessionTimeout: '2026-01-01T10:05:00.000Z', pausedAt: '2026-01-01T10:02:00.000Z',
  resumedAt: null, resetAt: null, remaining: 180,
}

async function catchCount(request: APIRequestContext, token: string): Promise<number> {
  const res = await request.get('/api/pokemon-catches', { headers: auth(token) })
  const rows = (await res.json()) as { count: number }[]
  return rows.reduce((sum, r) => sum + r.count, 0)
}

test.describe('authorization', () => {
  const protectedRoutes = [
    ['GET', '/api/auth/me'],
    ['GET', '/api/pokemon-catches'],
    ['GET', '/api/cycle-stats'],
    ['GET', '/api/timer-state'],
    ['PUT', '/api/timer-state'],
    ['POST', '/api/cycles'],
    ['POST', '/api/cycles/stopped'],
  ] as const

  for (const [method, path] of protectedRoutes) {
    test(`${method} ${path} requires a session`, async ({ request }) => {
      const res = await request.fetch(path, { method, data: method === 'GET' ? undefined : {} })
      expect(res.status()).toBe(401)
      expect(await res.json()).toEqual({ error: 'Unauthorized' })
    })

    test(`${method} ${path} rejects a forged session token`, async ({ request }) => {
      const res = await request.fetch(path, {
        method,
        headers: auth('forged-token'),
        data: method === 'GET' ? undefined : {},
      })
      expect(res.status()).toBe(401)
    })
  }

  test('an expired session is rejected', async ({ request, account }) => {
    await control.expireSessions(account.email)
    const res = await request.get('/api/auth/me', { headers: auth(account.token) })
    expect(res.status()).toBe(401)
  })

  test('/api/auth/me returns the session user', async ({ request, account }) => {
    const res = await request.get('/api/auth/me', { headers: auth(account.token) })
    expect(res.status()).toBe(200)
    expect((await res.json()).user).toMatchObject({ id: account.id, email: account.email })
  })
})

test.describe('CSRF origin checks', () => {
  const mutating = [
    ['POST', '/api/cycles', cycle()],
    ['POST', '/api/cycles/stopped', cycle({ elapsedSeconds: 60 })],
    ['PUT', '/api/timer-state', timerState],
    ['POST', '/api/auth/logout', {}],
    // The CSRF gate runs before the OTP rate limiters, so these never touch
    // the shared limiter that auth.e2e.ts depends on.
    ['POST', '/api/auth/request-otp', { email: 'csrf@e2e.test' }],
    ['POST', '/api/auth/verify-otp', { email: 'csrf@e2e.test', code: '123456' }],
  ] as const

  for (const [method, path, body] of mutating) {
    test(`${method} ${path} rejects a cross-site Origin`, async ({ request, account }) => {
      const res = await request.fetch(path, { method, headers: auth(account.token, FOREIGN), data: body })
      expect(res.status()).toBe(403)
    })

    test(`${method} ${path} rejects Sec-Fetch-Site: cross-site`, async ({ request, account }) => {
      const res = await request.fetch(path, {
        method,
        headers: auth(account.token, { 'sec-fetch-site': 'cross-site' }),
        data: body,
      })
      expect(res.status()).toBe(403)
    })
  }

  test('a cross-site logout does not destroy the session', async ({ request, account }) => {
    await request.post('/api/auth/logout', { headers: auth(account.token, FOREIGN) })
    expect((await request.get('/api/auth/me', { headers: auth(account.token) })).status()).toBe(200)
  })

  test('a same-origin request is accepted', async ({ request, account }) => {
    const res = await request.post('/api/cycles', {
      headers: auth(account.token, { origin: BASE_URL }),
      data: cycle(),
    })
    expect(res.status()).toBe(201)
  })
})

// A cross-site <form> can only send these content types without a CORS
// preflight, and req.json() would parse a JSON-shaped text/plain body — the
// login-CSRF vector. No Origin header here: the Content-Type rule must hold
// even for a browser that sends none.
test.describe('CSRF content-type checks', () => {
  const jsonBodied = [
    ['POST', '/api/cycles', cycle()],
    ['POST', '/api/cycles/stopped', cycle({ elapsedSeconds: 60 })],
    ['PUT', '/api/timer-state', timerState],
    ['POST', '/api/auth/request-otp', { email: 'csrf@e2e.test' }],
    ['POST', '/api/auth/verify-otp', { email: 'csrf@e2e.test', code: '123456' }],
  ] as const

  for (const [method, path, body] of jsonBodied) {
    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded']) {
      test(`${method} ${path} rejects Content-Type ${contentType}`, async ({ request, account }) => {
        const res = await request.fetch(path, {
          method,
          headers: auth(account.token, { 'content-type': contentType }),
          data: JSON.stringify(body),
        })
        expect(res.status()).toBe(415)
        expect(await res.json()).toEqual({ error: 'Content-Type must be application/json' })
      })
    }
  }

  test('a text/plain verify-otp does not sign anyone in or create a user', async ({ request }) => {
    const email = `csrf-login-${crypto.randomUUID().slice(0, 8)}@e2e.test`
    const res = await request.post('/api/auth/verify-otp', {
      headers: { 'content-type': 'text/plain' },
      data: JSON.stringify({ email, code: '123456' }),
    })
    expect(res.status()).toBe(415)
    expect(res.headers()['set-cookie']).toBeUndefined()
    expect(await control.userExists(email)).toBe(false)
  })
})

test.describe('validation', () => {
  test('request-otp rejects a body that is not JSON', async ({ request }) => {
    const res = await request.post('/api/auth/request-otp', {
      data: 'not json',
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status()).toBe(400)
    expect(await res.json()).toEqual({ error: 'Invalid email' })
  })

  test('request-otp rejects an over-long email', async ({ request }) => {
    const res = await request.post('/api/auth/request-otp', { data: { email: `${'a'.repeat(250)}@e2e.test` } })
    expect(res.status()).toBe(400)
  })

  test('verify-otp requires both email and a 6-character code', async ({ request }) => {
    for (const data of [{ email: 'a@e2e.test' }, { email: 'a@e2e.test', code: '1234567' }, { code: '123456' }]) {
      const res = await request.post('/api/auth/verify-otp', { data })
      expect(res.status()).toBe(400)
      expect(await res.json()).toEqual({ error: 'Invalid request' })
    }
  })

  test('verify-otp for an email with no pending code is rejected', async ({ request }) => {
    const res = await request.post('/api/auth/verify-otp', { data: { email: 'nobody@e2e.test', code: '123456' } })
    expect(res.status()).toBe(400)
    expect(await res.json()).toEqual({ error: 'Code expired or not found' })
  })

  const badCycles = {
    'an unknown phase': cycle({ phase: 'NAP' }),
    'a negative duration': cycle({ focusDuration: -1 }),
    'a fractional duration': cycle({ focusDuration: 1.5 }),
    'a duration over 24h': cycle({ focusDuration: 86_401 }),
    'a missing cycleId': cycle({ cycleId: undefined }),
    'an empty cycleId': cycle({ cycleId: '' }),
  }

  for (const [label, body] of Object.entries(badCycles)) {
    test(`POST /api/cycles rejects ${label}`, async ({ request, account }) => {
      const res = await request.post('/api/cycles', { headers: auth(account.token), data: body })
      expect(res.status()).toBe(400)
    })
  }

  test('POST /api/cycles/stopped rejects a missing or negative elapsedSeconds', async ({ request, account }) => {
    for (const data of [cycle(), cycle({ elapsedSeconds: -5 })]) {
      const res = await request.post('/api/cycles/stopped', { headers: auth(account.token), data })
      expect(res.status()).toBe(400)
    }
  })

  test('PUT /api/timer-state rejects a malformed state', async ({ request, account }) => {
    for (const data of [{}, { ...timerState, status: 'DONE' }, { ...timerState, remaining: -1 }]) {
      const res = await request.put('/api/timer-state', { headers: auth(account.token), data })
      expect(res.status()).toBe(400)
    }
  })

  test('request bodies over 64 KB are refused', async ({ request }) => {
    const res = await request.post('/api/auth/request-otp', { data: { email: 'x'.repeat(70 * 1024) } })
    expect(res.status()).toBe(413)
  })
})

test.describe('cycles', () => {
  test('a completed cycle awards a Gen 1 catch', async ({ request, account }) => {
    const res = await request.post('/api/cycles', { headers: auth(account.token), data: cycle() })
    expect(res.status()).toBe(201)
    const body = await res.json()
    expect(body.catch.speciesId).toBeGreaterThanOrEqual(1)
    expect(body.catch.speciesId).toBeLessThanOrEqual(151)
  })

  test('replaying the same cycleId is idempotent and returns the original catch', async ({ request, account }) => {
    const data = cycle()
    const first = await request.post('/api/cycles', { headers: auth(account.token), data })
    const second = await request.post('/api/cycles', { headers: auth(account.token), data })

    expect(first.status()).toBe(201)
    expect(second.status()).toBe(200)
    expect((await second.json()).catch.speciesId).toBe((await first.json()).catch.speciesId)
    expect(await catchCount(request, account.token)).toBe(1)
  })

  test('a replayed cycle reports the same caughtAt as the original response', async ({ request, account }) => {
    test.fail(true, 'BUG: the 201 response echoes a millisecond timestamp, but the row is stored at 1s precision, so the replay differs')

    const data = cycle()
    const first = await (await request.post('/api/cycles', { headers: auth(account.token), data })).json()
    const second = await (await request.post('/api/cycles', { headers: auth(account.token), data })).json()
    expect(second.catch.caughtAt).toBe(first.catch.caughtAt)
  })

  test("another user's cycleId is a conflict and leaks nothing", async ({ request, account }) => {
    const data = cycle()
    await request.post('/api/cycles', { headers: auth(account.token), data })

    const intruder = await control.createUser()
    const res = await request.post('/api/cycles', { headers: auth(intruder.token), data })

    expect(res.status()).toBe(409)
    expect(JSON.stringify(await res.json())).not.toContain('speciesId')
    expect(await catchCount(request, intruder.token)).toBe(0)
  })

  test('a stopped cycle earns no catch and its elapsed time is clamped to the planned length', async ({ request, account }) => {
    const data = cycle({ elapsedSeconds: 5000 })
    const res = await request.post('/api/cycles/stopped', { headers: auth(account.token), data })
    expect(res.status()).toBe(201)

    expect(await control.listPhases(account.email)).toMatchObject([
      { outcome: 'STOPPED', elapsedSeconds: 1500 },
    ])
    expect(await catchCount(request, account.token)).toBe(0)
  })

  test('replaying a stopped cycle is idempotent', async ({ request, account }) => {
    const data = cycle({ elapsedSeconds: 60 })
    expect((await request.post('/api/cycles/stopped', { headers: auth(account.token), data })).status()).toBe(201)
    expect((await request.post('/api/cycles/stopped', { headers: auth(account.token), data })).status()).toBe(200)
    expect(await control.listPhases(account.email)).toHaveLength(1)
  })

  test("a stopped cycle reusing another user's cycleId is a conflict", async ({ request, account }) => {
    const data = cycle({ elapsedSeconds: 60 })
    await request.post('/api/cycles/stopped', { headers: auth(account.token), data })

    const intruder = await control.createUser()
    const res = await request.post('/api/cycles/stopped', { headers: auth(intruder.token), data })
    expect(res.status()).toBe(409)
  })
})

test.describe('timer state', () => {
  test('is null for a new account, then round-trips what was PUT', async ({ request, account }) => {
    const empty = await request.get('/api/timer-state', { headers: auth(account.token) })
    expect(await empty.json()).toEqual({ state: null })

    const put = await request.put('/api/timer-state', { headers: auth(account.token), data: timerState })
    expect(put.status()).toBe(200)

    const got = await request.get('/api/timer-state', { headers: auth(account.token) })
    expect(await got.json()).toEqual({ state: timerState })
  })

  test('is isolated per user', async ({ request, account }) => {
    await request.put('/api/timer-state', { headers: auth(account.token), data: timerState })
    const other = await control.createUser()

    const res = await request.get('/api/timer-state', { headers: auth(other.token) })
    expect(await res.json()).toEqual({ state: null })
  })
})

test.describe('logout', () => {
  test('destroys the session and expires the cookie', async ({ request, account }) => {
    const res = await request.post('/api/auth/logout', { headers: auth(account.token) })
    expect(res.status()).toBe(200)
    expect(res.headers()['set-cookie']).toMatch(/pokedoro_session=;.*Max-Age=0/)

    expect((await request.get('/api/auth/me', { headers: auth(account.token) })).status()).toBe(401)
  })

  test('without a session is a harmless no-op', async ({ request }) => {
    const res = await request.post('/api/auth/logout')
    expect(res.status()).toBe(200)
  })
})

test('unknown paths fall back to the SPA shell', async ({ request }) => {
  const res = await request.get('/some/deep/link')
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toContain('text/html')
  expect(await res.text()).toContain('<div id="root">')
})
