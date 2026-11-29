import { and, eq } from 'drizzle-orm'

import { db } from '@/server/db/client'
import { pomodoroCycles, pokemonCatches } from '@/server/db/schema'
import { rejectCrossSiteJsonRequest } from '@/server/lib/csrf'
import { toPhaseRecord } from '@/server/lib/phaseRecord'
import { getSessionUser, parseSessionCookie } from '@/server/lib/session'
import { plannedSeconds } from '@/server/lib/plannedSeconds'
import { rollCatch } from '@/server/pokemon/rollCatch'
import { caughtPokemonSchema } from '@/shared/schemas/pokemonCatch'
import { cyclePayloadSchema, MIN_CATCH_PHASE_SECONDS } from '@/shared/schemas/pomodoroCycle'
import { longBreakClosesSet } from '@/shared/stats/groupIntoSets'

/**
 * Tolerance for the pacing check below: the previous phase's end is the
 * server time its POST arrived (stored at 1-second precision), so network
 * latency differences between two POSTs can make a genuine gap look a few
 * seconds shorter than the phase that filled it.
 */
export const PACING_SLACK_SECONDS = 5

const CATCH_ERROR = 'Couldn\'t catch it — try again'

type CaughtPokemon = { speciesId: number; caughtAt: string }

type RecordOutcome =
  | { kind: 'created'; catch: CaughtPokemon }
  | { kind: 'replayed'; catch: CaughtPokemon }
  | { kind: 'conflict' }
  | { kind: 'too_soon'; retryAfterSeconds: number }

/**
 * Records a completed phase and awards its Pokémon catch.
 *
 * The client chooses the phase and its durations, so the server guards the
 * reward itself (anti-farming):
 * - the phase must be at least MIN_CATCH_PHASE_SECONDS long;
 * - pacing: at least the phase's planned length (minus PACING_SLACK_SECONDS)
 *   must have passed, in server time, since the user's previous recorded
 *   phase ended — one user runs one timer, so genuine phases can't overlap;
 * - a LONG_BREAK only rolls with long-break odds when it closes a set
 *   (see `longBreakClosesSet`); otherwise it rolls with SHORT_BREAK odds.
 *
 * Idempotent on the client-generated `cycleId`: replaying it returns the
 * original catch (200); a `cycleId` owned by someone else is a 409.
 */
export async function createCycle(req: Request): Promise<Response> {
  const rejected = rejectCrossSiteJsonRequest(req)
  if (rejected) return rejected

  const token = parseSessionCookie(req.headers.get('cookie'))
  const user = await getSessionUser(token)

  if (!user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const parsed = cyclePayloadSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return Response.json({ error: 'Invalid request' }, { status: 400 })
  }

  const { cycleId, phase, ...durations } = parsed.data
  const planned = plannedSeconds({ phase, ...durations })

  if (planned < MIN_CATCH_PHASE_SECONDS) {
    return Response.json(
      { ok: false, error: `Phases shorter than ${MIN_CATCH_PHASE_SECONDS} seconds don't earn a catch` },
      { status: 422 },
    )
  }

  const now = new Date()

  try {
    // Deliberately synchronous (bun:sqlite): the replay check, the pacing
    // check and both inserts run with no await in between, so concurrent
    // POSTs can't all read the same "previous phase" and each pass pacing.
    const outcome = db.transaction((tx): RecordOutcome => {
      const existing = tx
        .select({ userId: pomodoroCycles.userId })
        .from(pomodoroCycles)
        .where(eq(pomodoroCycles.id, cycleId))
        .get()

      if (existing) {
        const existingCatch = existing.userId === user.id
          ? tx
            .select()
            .from(pokemonCatches)
            .where(and(eq(pokemonCatches.cycleId, cycleId), eq(pokemonCatches.userId, user.id)))
            .get()
          : undefined

        // Never reveal another user's catch for a colliding cycleId.
        if (!existingCatch) return { kind: 'conflict' }

        return {
          kind: 'replayed',
          catch: { speciesId: existingCatch.speciesId, caughtAt: existingCatch.caughtAt.toISOString() },
        }
      }

      const history = tx.select().from(pomodoroCycles).where(eq(pomodoroCycles.userId, user.id)).all()

      const lastEndedAt = Math.max(0, ...history.map((row) => row.completedAt.getTime()))
      if (lastEndedAt > 0) {
        const elapsedSeconds = (now.getTime() - lastEndedAt) / 1000
        const requiredSeconds = planned - PACING_SLACK_SECONDS
        if (elapsedSeconds < requiredSeconds) {
          return { kind: 'too_soon', retryAfterSeconds: Math.ceil(requiredSeconds - elapsedSeconds) }
        }
      }

      const earnsLongBreakOdds = phase === 'LONG_BREAK'
        && longBreakClosesSet(history.map((row) => toPhaseRecord(row, null)), now.toISOString())
      const species = rollCatch(phase === 'LONG_BREAK' && !earnsLongBreakOdds ? 'SHORT_BREAK' : phase)

      tx.insert(pomodoroCycles).values({
        id: cycleId,
        userId: user.id,
        phase,
        ...durations,
        completedAt: now,
        createdAt: now,
        outcome: 'COMPLETED',
        elapsedSeconds: planned,
      }).run()

      tx.insert(pokemonCatches).values({
        id: crypto.randomUUID(),
        userId: user.id,
        cycleId,
        speciesId: species.id,
        caughtAt: now,
      }).run()

      return { kind: 'created', catch: { speciesId: species.id, caughtAt: now.toISOString() } }
    })

    switch (outcome.kind) {
      case 'created':
        return Response.json({ ok: true, catch: caughtPokemonSchema.parse(outcome.catch) }, { status: 201 })
      case 'replayed':
        return Response.json({ ok: true, catch: caughtPokemonSchema.parse(outcome.catch) }, { status: 200 })
      case 'conflict':
        return Response.json({ ok: false, error: CATCH_ERROR }, { status: 409 })
      case 'too_soon':
        return Response.json(
          { ok: false, error: 'Too soon to catch another Pokémon', retryAfterSeconds: outcome.retryAfterSeconds },
          { status: 429, headers: { 'Retry-After': String(outcome.retryAfterSeconds) } },
        )
    }
  } catch (error) {
    console.error('Failed to record cycle and catch', {
      userId: user.id,
      cycleId,
      phase,
      error,
    })
    return Response.json({ ok: false, error: CATCH_ERROR }, { status: 500 })
  }
}
