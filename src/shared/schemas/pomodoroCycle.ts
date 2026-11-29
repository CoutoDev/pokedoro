import { z } from 'zod'

// 24h ceiling is far beyond any realistic focus/break length; it just keeps
// junk numeric input (negatives, non-integers, absurdly large values) out.
const durationSeconds = z.number().int().min(0).max(24 * 60 * 60)
// Client-sent ISO date strings are ~24-33 chars; 100 is a generous cap.
const isoDateString = z.string().max(100).nullable()

/**
 * The shortest phase that earns a Pokémon catch. Enforced by `POST /api/cycles`
 * (anti-farming) and used as the Settings dialog's input floor, so the UI can
 * never configure a phase the server will refuse to reward.
 */
export const MIN_CATCH_PHASE_SECONDS = 60

export const phaseSchema = z.enum(['FOCUS', 'SHORT_BREAK', 'LONG_BREAK'])
export const statusSchema = z.enum(['IDLE', 'RUNNING', 'PAUSED'])

/**
 * Wire format for the timer state synced to `/api/timer-state` and persisted
 * verbatim as JSON in `timer_states.state`: the single source of truth for
 * that shape, shared by the server's validation and the client's
 * `reviveTimerState`, so the two can no longer drift apart.
 */
export const timerStateWireSchema = z.object({
  id: z.string().min(1).max(200),
  phase: phaseSchema,
  status: statusSchema,
  focusDuration: durationSeconds,
  shortBreakDuration: durationSeconds,
  longBreakDuration: durationSeconds,
  sessionTimeout: isoDateString,
  pausedAt: isoDateString,
  resumedAt: isoDateString,
  resetAt: isoDateString,
  remaining: durationSeconds,
})

export type TimerStateWire = z.infer<typeof timerStateWireSchema>

/** Payload for `POST /api/cycles`: the phase and durations a completed cycle ran with. */
export const cyclePayloadSchema = z.object({
  phase: phaseSchema,
  focusDuration: durationSeconds,
  shortBreakDuration: durationSeconds,
  longBreakDuration: durationSeconds,
  /**
   * Client-supplied cycle ID for idempotency.
   * Enables at-most-one-catch-per-cycle guarantee via UNIQUE constraint on pokemon_catches.cycleId.
   */
  cycleId: z.string().min(1).max(200),
})

export type CyclePayload = z.infer<typeof cyclePayloadSchema>

/**
 * Payload for `POST /api/cycles/stopped`: a phase the user reset before it
 * ran to zero. Same idempotency key scheme as `cyclePayloadSchema`; the server
 * clamps `elapsedSeconds` to the phase's planned duration.
 */
export const stoppedCyclePayloadSchema = cyclePayloadSchema.extend({
  elapsedSeconds: durationSeconds,
})

export type StoppedCyclePayload = z.infer<typeof stoppedCyclePayloadSchema>
