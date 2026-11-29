import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { eq } from 'drizzle-orm'

import { db } from '@/server/db/client'
import { pomodoroCycles, pokemonCatches, users } from '@/server/db/schema'
import { createSession, SESSION_COOKIE_NAME } from '@/server/lib/session'
import * as rollCatchModule from '@/server/pokemon/rollCatch'
import { caughtPokemonSchema } from '@/shared/schemas/pokemonCatch'

import { createCycle, PACING_SLACK_SECONDS } from './cycles'

async function createUserWithSession(email: string) {
  const id = crypto.randomUUID()
  const now = new Date()

  await db.insert(users).values({ id, email, createdAt: now, updatedAt: now })
  const token = await createSession(id)

  return { id, token }
}

/**
 * happy-dom's `Request` (registered globally for DOM tests) strips the
 * `cookie` header when it's passed via the constructor's `headers` init, as
 * it's a forbidden request-header name per the Fetch spec. Appending it to
 * `req.headers` after construction isn't guarded, so this is the only way to
 * simulate an authenticated request in this environment.
 */
function postRequest(body: unknown, token?: string) {
  const req = new Request('http://localhost/api/cycles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  if (token) req.headers.append('cookie', `${SESSION_COOKIE_NAME}=${token}`)

  return req
}

afterEach(() => {
  mock.restore()
})

const focusCycle = (overrides: Record<string, unknown> = {}) => ({
  cycleId: crypto.randomUUID(),
  phase: 'FOCUS',
  focusDuration: 1500,
  shortBreakDuration: 300,
  longBreakDuration: 900,
  ...overrides,
})

/** Seeds a recorded phase for `userId` that ended `secondsAgo` seconds before now. */
async function seedPhase(
  userId: string,
  { phase = 'FOCUS', outcome = 'COMPLETED', secondsAgo }: { phase?: 'FOCUS' | 'SHORT_BREAK' | 'LONG_BREAK'; outcome?: 'COMPLETED' | 'STOPPED'; secondsAgo: number },
) {
  const endedAt = new Date(Date.now() - secondsAgo * 1000)
  await db.insert(pomodoroCycles).values({
    id: crypto.randomUUID(),
    userId,
    phase,
    focusDuration: 1500,
    shortBreakDuration: 300,
    longBreakDuration: 900,
    completedAt: endedAt,
    createdAt: endedAt,
    outcome,
    elapsedSeconds: 1500,
  })
}

async function phaseCount(userId: string) {
  return (await db.select().from(pomodoroCycles).where(eq(pomodoroCycles.userId, userId))).length
}

describe('createCycle', () => {
  it('returns 403 when the request comes from an untrusted origin', async () => {
    const req = postRequest({})
    req.headers.append('origin', 'https://evil.example.com')

    const res = await createCycle(req)

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Forbidden' })
  })

  it('returns 401 when there is no session cookie', async () => {
    const res = await createCycle(postRequest({}))

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Unauthorized' })
  })

  it('returns 400 when the request body fails validation', async () => {
    const { id, token } = await createUserWithSession('cycles-invalid@example.com')

    const res = await createCycle(postRequest({
      phase: 'NOT_A_PHASE',
      cycleId: 'test-cycle-1',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
    }, token))

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Invalid request' })

    // Verify no cycles or catches were inserted (validation prevented any DB writes)
    const cycles = await db.select().from(pomodoroCycles).where(eq(pomodoroCycles.userId, id))
    const catches = await db.select().from(pokemonCatches).where(eq(pokemonCatches.userId, id))
    expect(cycles).toHaveLength(0)
    expect(catches).toHaveLength(0)
  })

  it('returns 400 when cycleId is missing', async () => {
    const { token } = await createUserWithSession('cycles-nocycleid@example.com')

    const res = await createCycle(postRequest({
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
    }, token))

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Invalid request' })
  })

  it('returns 400 when the request body is not valid JSON', async () => {
    const { token } = await createUserWithSession('cycles-badjson@example.com')

    const res = await createCycle(postRequest('not json', token))

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Invalid request' })
  })

  it('persists a completed cycle and catch for the authenticated user', async () => {
    const { id, token } = await createUserWithSession('cycles-user@example.com')
    const cycleId = crypto.randomUUID()

    const res = await createCycle(postRequest({
      cycleId,
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
    }, token))

    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toEqual({
      ok: true,
      catch: expect.objectContaining({
        speciesId: expect.any(Number),
        caughtAt: expect.any(String),
      }),
    })

    // Verify cycle was inserted with client-supplied cycleId
    const [cycle] = await db
      .select()
      .from(pomodoroCycles)
      .where(eq(pomodoroCycles.userId, id))
    expect(cycle).toBeDefined()
    expect(cycle?.id).toBe(cycleId)
    expect(cycle).toMatchObject({
      userId: id,
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
      outcome: 'COMPLETED',
      elapsedSeconds: 1500,
    })

    // Verify catch was inserted with the same cycleId
    const [catchRecord] = await db
      .select()
      .from(pokemonCatches)
      .where(eq(pokemonCatches.cycleId, cycleId))
    expect(catchRecord).toBeDefined()
    expect(catchRecord?.userId).toBe(id)
    expect(catchRecord?.cycleId).toBe(cycleId)
    expect(catchRecord?.speciesId).toBeGreaterThanOrEqual(1)
    expect(catchRecord?.speciesId).toBeLessThanOrEqual(151)

    // Verify response catch data matches database
    const parsed = caughtPokemonSchema.parse(body.catch)
    expect(parsed.speciesId).toBe(catchRecord!.speciesId)
  })

  it('returns 200 with existing catch when duplicate cycleId is POSTed (idempotency)', async () => {
    const { id, token } = await createUserWithSession('cycles-idempotent@example.com')
    const cycleId = crypto.randomUUID()

    // First POST
    const res1 = await createCycle(postRequest({
      cycleId,
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
    }, token))

    expect(res1.status).toBe(201)
    const body1 = await res1.json()
    expect(body1.ok).toBe(true)
    const catch1 = body1.catch

    // Second POST with same cycleId (simulates network retry)
    const res2 = await createCycle(postRequest({
      cycleId,
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
    }, token))

    expect(res2.status).toBe(200) // Idempotent: returns 200, not 409
    const body2 = await res2.json()
    expect(body2.ok).toBe(true)
    // Same catch data (speciesId matches, timestamp may differ due to DB precision)
    expect(body2.catch.speciesId).toBe(catch1.speciesId)
    expect(body2.catch.caughtAt).toBeDefined()

    // Verify exactly one catch row exists (no duplicate)
    const catches = await db
      .select()
      .from(pokemonCatches)
      .where(eq(pokemonCatches.cycleId, cycleId))
    expect(catches).toHaveLength(1)
  })

  it('rolls back cycle and catch on constraint violation for duplicate cycleId on PRIMARY KEY', async () => {
    const { id, token } = await createUserWithSession('cycles-rollback@example.com')
    const cycleId = 'test-cycle-duplicate'

    // Insert a cycle directly
    const now = new Date()
    await db.insert(pomodoroCycles).values({
      id: cycleId,
      userId: id,
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
      completedAt: now,
      createdAt: now,
    })

    // Try to POST with same cycleId (should fail on cycle insert, trigger idempotency lookup)
    const res = await createCycle(postRequest({
      cycleId,
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
    }, token))

    // Should return 409 Conflict (no existing catch found for current user + cycleId)
    // This indicates a constraint violation that we couldn't recover from (no idempotent data found)
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.ok).toBe(false)
    expect(body.error).toBe('Couldn\'t catch it — try again')

    // Verify no duplicate cycles or catches were created
    const cycles = await db
      .select()
      .from(pomodoroCycles)
      .where(eq(pomodoroCycles.id, cycleId))
    expect(cycles).toHaveLength(1)

    const catches = await db
      .select()
      .from(pokemonCatches)
      .where(eq(pokemonCatches.cycleId, cycleId))
    expect(catches).toHaveLength(0)
  })

  it('verifies idempotency on duplicate POST: no duplicates created when catch recovery lookup succeeds', async () => {
    const { id, token } = await createUserWithSession('cycles-idempotent-both-tables@example.com')
    const cycleId = crypto.randomUUID()

    // Step 1: Successfully POST a cycle with cycleId, creating both cycle and catch
    const res1 = await createCycle(postRequest({
      cycleId,
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
    }, token))

    expect(res1.status).toBe(201)
    const cycles1 = await db
      .select()
      .from(pomodoroCycles)
      .where(eq(pomodoroCycles.userId, id))
    const catches1 = await db
      .select()
      .from(pokemonCatches)
      .where(eq(pokemonCatches.userId, id))

    expect(cycles1).toHaveLength(1)
    expect(catches1).toHaveLength(1)

    // Step 2: Try to POST again with same cycleId (network retry / duplicate request)
    // The cycle insert will fail (PRIMARY KEY on pomodoro_cycles.id)
    // Recovery lookup finds existing catch, returns 200 idempotent
    const res2 = await createCycle(postRequest({
      cycleId,
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
    }, token))

    // Should return 200 idempotent (not 500, because recovery lookup finds existing catch)
    expect(res2.status).toBe(200)
    const body2 = await res2.json()
    expect(body2.ok).toBe(true)

    // Verify NO new rows were created (idempotency: exactly same counts as before)
    const cycles2 = await db
      .select()
      .from(pomodoroCycles)
      .where(eq(pomodoroCycles.userId, id))
    const catches2 = await db
      .select()
      .from(pokemonCatches)
      .where(eq(pokemonCatches.userId, id))

    // Still only 1 cycle and 1 catch (no duplicates created on second POST)
    expect(cycles2).toHaveLength(1)
    expect(catches2).toHaveLength(1)
  })

  it('does not leak another user\'s catch data on cycleId collision', async () => {
    const { id: userId1, token: token1 } = await createUserWithSession('cycles-user1@example.com')
    const { token: token2 } = await createUserWithSession('cycles-user2@example.com')

    const cycleId = crypto.randomUUID()

    // User 1 successfully creates a cycle and catch with cycleId
    const res1 = await createCycle(postRequest({
      cycleId,
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
    }, token1))

    expect(res1.status).toBe(201)
    const body1 = await res1.json()
    const user1Catch = body1.catch
    expect(user1Catch).toBeDefined()

    // User 2 attempts to POST with the SAME cycleId (collision attack / race condition)
    // Recovery lookup should filter by userId and NOT return User 1's catch data
    const res2 = await createCycle(postRequest({
      cycleId,
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
    }, token2))

    // Should return 409 Conflict (no matching row for current user + cycleId)
    expect(res2.status).toBe(409)
    const body2 = await res2.json()
    expect(body2.ok).toBe(false)

    // CRITICAL: Verify User 1's catch data is NOT leaked to User 2
    // If the bug exists, body2.catch would equal user1Catch (data leak)
    expect(body2.catch).toBeUndefined()

    // Verify User 1 still has exactly 1 catch (no duplicates from User 2's attempt)
    const user1Catches = await db
      .select()
      .from(pokemonCatches)
      .where(eq(pokemonCatches.userId, userId1))
    expect(user1Catches).toHaveLength(1)
  })

  it('returns 500 and logs when the transaction fails with a non-constraint error', async () => {
    const { id: userId, token } = await createUserWithSession('cycles-db-error@example.com')
    spyOn(db, 'transaction').mockImplementation(() => {
      throw Object.assign(new Error('disk I/O error'), { code: 'SQLITE_IOERR' })
    })
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {})

    const res = await createCycle(postRequest({
      cycleId: crypto.randomUUID(),
      phase: 'FOCUS',
      focusDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
    }, token))

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ ok: false, error: 'Couldn\'t catch it — try again' })
    expect(errorSpy).toHaveBeenCalledWith(
      'Failed to record cycle and catch',
      expect.objectContaining({ userId, phase: 'FOCUS' }),
    )
  })

  describe('anti-farming', () => {
    it('returns 422 and records nothing when the phase is shorter than a minute', async () => {
      const { id, token } = await createUserWithSession('farm-short@example.com')

      const res = await createCycle(postRequest(focusCycle({ focusDuration: 59 }), token))

      expect(res.status).toBe(422)
      expect((await res.json()).ok).toBe(false)
      expect(await phaseCount(id)).toBe(0)
    })

    it('only applies the minimum to the phase that was completed', async () => {
      const { token } = await createUserWithSession('farm-short-other@example.com')

      const res = await createCycle(postRequest(focusCycle({ shortBreakDuration: 30 }), token))

      expect(res.status).toBe(201)
    })

    it('returns 429 with Retry-After when a phase completes sooner than its length after the previous one', async () => {
      const { id, token } = await createUserWithSession('farm-pacing@example.com')
      await seedPhase(id, { secondsAgo: 60 })

      const res = await createCycle(postRequest(focusCycle(), token))

      expect(res.status).toBe(429)
      const retryAfter = 1500 - PACING_SLACK_SECONDS - 60
      expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(retryAfter - 1)
      expect(Number(res.headers.get('Retry-After'))).toBeLessThanOrEqual(retryAfter + 1)
      expect(await res.json()).toMatchObject({ ok: false, error: 'Too soon to catch another Pokémon' })
      expect(await phaseCount(id)).toBe(1)
      expect(await db.select().from(pokemonCatches).where(eq(pokemonCatches.userId, id))).toHaveLength(0)
    })

    it('accepts a phase once its length (minus the slack) has passed since the previous one', async () => {
      const { token, id } = await createUserWithSession('farm-pacing-ok@example.com')
      await seedPhase(id, { secondsAgo: 1500 - PACING_SLACK_SECONDS + 1 })

      const res = await createCycle(postRequest(focusCycle(), token))

      expect(res.status).toBe(201)
    })

    it('paces against stopped phases too', async () => {
      const { id, token } = await createUserWithSession('farm-pacing-stopped@example.com')
      await seedPhase(id, { outcome: 'STOPPED', secondsAgo: 10 })

      const res = await createCycle(postRequest(focusCycle(), token))

      expect(res.status).toBe(429)
    })

    it('still replays an already-recorded cycleId (200), even inside the pacing window', async () => {
      const { token } = await createUserWithSession('farm-replay@example.com')
      const body = focusCycle()

      const first = await createCycle(postRequest(body, token))
      const replay = await createCycle(postRequest(body, token))

      expect(first.status).toBe(201)
      expect(replay.status).toBe(200)
      expect((await replay.json()).catch.speciesId).toBe((await first.json()).catch.speciesId)
    })

    it('awards exactly one catch when many completions are POSTed concurrently', async () => {
      const { id, token } = await createUserWithSession('farm-concurrent@example.com')

      const responses = await Promise.all(
        Array.from({ length: 10 }, () => createCycle(postRequest(focusCycle(), token))),
      )

      expect(responses.map((r) => r.status).sort()).toEqual([201, ...Array(9).fill(429)])
      expect(await db.select().from(pokemonCatches).where(eq(pokemonCatches.userId, id))).toHaveLength(1)
    })

    it('rolls a long break that does not close a set with short-break odds', async () => {
      const { id, token } = await createUserWithSession('farm-long-break@example.com')
      const rollSpy = spyOn(rollCatchModule, 'rollCatch')

      const res = await createCycle(postRequest(focusCycle({ phase: 'LONG_BREAK' }), token))

      expect(res.status).toBe(201)
      expect(rollSpy).toHaveBeenCalledWith('SHORT_BREAK')
      // Only the odds change: the phase is still recorded as the long break it was.
      const [row] = await db.select().from(pomodoroCycles).where(eq(pomodoroCycles.userId, id))
      expect(row?.phase).toBe('LONG_BREAK')
    })

    it('rolls a long break that closes a set with long-break odds', async () => {
      const { id, token } = await createUserWithSession('farm-long-break-set@example.com')
      for (const secondsAgo of [8000, 7000, 6000, 5000]) await seedPhase(id, { secondsAgo })
      const rollSpy = spyOn(rollCatchModule, 'rollCatch')

      const res = await createCycle(postRequest(focusCycle({ phase: 'LONG_BREAK' }), token))

      expect(res.status).toBe(201)
      expect(rollSpy).toHaveBeenCalledWith('LONG_BREAK')
    })
  })
})
