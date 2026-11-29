/**
 * E2E test server: boots the real app (src/server/index.ts, unmodified) against
 * a throwaway SQLite file, plus a loopback-only "control" server living in the
 * same process so tests can seed data and inspect state that has no public API
 * (OTP codes, rate-limit buckets, session expiry).
 *
 * Started by Playwright's `webServer` (see playwright.config.ts) with
 * `bun --no-env-file`, so the developer's .env (real RESEND_API_KEY, dev DB)
 * is never loaded. Never import this file from app code.
 */
import { mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { format } from 'node:util'

const DATABASE_PATH = required('DATABASE_PATH')
const CONTROL_PORT = Number(required('E2E_CONTROL_PORT'))

if (process.env.RESEND_API_KEY) {
  throw new Error('e2e server refuses to start with RESEND_API_KEY set — it would send real emails')
}

// The db client opens DATABASE_PATH at import time, so the stale file has to go
// before anything imports it — hence every app import below is dynamic.
mkdirSync(dirname(DATABASE_PATH), { recursive: true })
for (const suffix of ['', '-journal', '-wal', '-shm']) rmSync(DATABASE_PATH + suffix, { force: true })

const { db } = await import('@/server/db/client')
const { migrate } = await import('drizzle-orm/bun-sqlite/migrator')
migrate(db, { migrationsFolder: new URL('../../src/server/db/migrations', import.meta.url).pathname })

const { eq, sql } = await import('drizzle-orm')
const schema = await import('@/server/db/schema')
const { createSession } = await import('@/server/lib/session')
const { resetRateLimits } = await import('@/server/lib/rateLimit')

// With RESEND_API_KEY unset the app logs `[dev] OTP for <email>: <code>`
// instead of emailing it; capture the latest code per email for tests.
const OTP_LOG = /^\[dev\] OTP for (.+): (\d{6})$/
const latestOtp = new Map<string, string>()
const originalLog = console.log
console.log = (...args: unknown[]) => {
  const match = format(...args).match(OTP_LOG)
  if (match) latestOtp.set(match[1]!, match[2]!)
  originalLog(...args)
}

type PhaseSeed = {
  phase: 'FOCUS' | 'SHORT_BREAK' | 'LONG_BREAK'
  outcome?: 'COMPLETED' | 'STOPPED'
  /** Seconds; defaults to the full planned duration. */
  elapsedSeconds?: number
  /** ISO timestamp the phase ended. Seeds must use distinct values: timestamps are stored at 1s precision. */
  endedAt: string
  /** Catch for a COMPLETED phase. */
  speciesId?: number
  focusDuration?: number
  shortBreakDuration?: number
  longBreakDuration?: number
}

async function userByEmail(email: string) {
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email)).limit(1)
  if (!user) throw new Error(`no user ${email}`)
  return user
}

const json = (body: unknown, status = 200) => Response.json(body, { status })

Bun.serve({
  hostname: '127.0.0.1',
  port: CONTROL_PORT,
  routes: {
    '/health': () => json({ ok: true }),

    '/otp': {
      GET: (req) => {
        const email = new URL(req.url).searchParams.get('email') ?? ''
        const code = latestOtp.get(email)
        return code ? json({ code }) : json({ error: 'no otp' }, 404)
      },
    },

    '/otp/expire': {
      POST: async (req) => {
        const { email } = (await req.json()) as { email: string }
        await db
          .update(schema.otpCodes)
          .set({ expiresAt: new Date(Date.now() - 60_000) })
          .where(eq(schema.otpCodes.email, email))
        return json({ ok: true })
      },
    },

    '/rate-limits/reset': {
      POST: () => {
        resetRateLimits()
        return json({ ok: true })
      },
    },

    /** Creates a user and a session for it; returns the raw session token. */
    '/users': {
      POST: async (req) => {
        const { email } = (await req.json()) as { email: string }
        const now = new Date()
        const id = crypto.randomUUID()
        await db.insert(schema.users).values({ id, email, createdAt: now, updatedAt: now })
        const token = await createSession(id)
        return json({ id, email, token })
      },
    },

    /** A new session for an existing user — "signing in again" without OTP traffic. */
    '/sessions': {
      POST: async (req) => {
        const { email } = (await req.json()) as { email: string }
        const user = await userByEmail(email)
        return json({ id: user.id, email, token: await createSession(user.id) })
      },
    },

    '/sessions/revoke': {
      POST: async (req) => {
        const { email } = (await req.json()) as { email: string }
        const user = await userByEmail(email)
        await db.delete(schema.sessions).where(eq(schema.sessions.userId, user.id))
        return json({ ok: true })
      },
    },

    '/sessions/expire': {
      POST: async (req) => {
        const { email } = (await req.json()) as { email: string }
        const user = await userByEmail(email)
        await db
          .update(schema.sessions)
          .set({ expiresAt: new Date(Date.now() - 60_000) })
          .where(eq(schema.sessions.userId, user.id))
        return json({ ok: true })
      },
    },

    /** Inserts phase rows (and their catches) with explicit timestamps. */
    '/phases': {
      POST: async (req) => {
        const { email, phases } = (await req.json()) as { email: string; phases: PhaseSeed[] }
        const user = await userByEmail(email)

        for (const seed of phases) {
          const durations = {
            focusDuration: seed.focusDuration ?? 25 * 60,
            shortBreakDuration: seed.shortBreakDuration ?? 5 * 60,
            longBreakDuration: seed.longBreakDuration ?? 15 * 60,
          }
          const planned = {
            FOCUS: durations.focusDuration,
            SHORT_BREAK: durations.shortBreakDuration,
            LONG_BREAK: durations.longBreakDuration,
          }[seed.phase]
          const endedAt = new Date(seed.endedAt)
          const cycleId = crypto.randomUUID()
          const outcome = seed.outcome ?? 'COMPLETED'

          await db.insert(schema.pomodoroCycles).values({
            id: cycleId,
            userId: user.id,
            phase: seed.phase,
            ...durations,
            completedAt: endedAt,
            createdAt: endedAt,
            outcome,
            elapsedSeconds: seed.elapsedSeconds ?? planned,
          })

          if (outcome === 'COMPLETED' && seed.speciesId !== undefined) {
            await db.insert(schema.pokemonCatches).values({
              id: crypto.randomUUID(),
              userId: user.id,
              cycleId,
              speciesId: seed.speciesId,
              caughtAt: endedAt,
            })
          }
        }

        return json({ ok: true })
      },
    },

    /**
     * Shifts a user's recorded phases and catches `seconds` into the past —
     * a stand-in for server time passing, since `page.clock` only fakes the
     * browser's clock and POST /api/cycles paces completions in server time.
     */
    '/phases/backdate': {
      POST: async (req) => {
        const { email, seconds } = (await req.json()) as { email: string; seconds: number }
        const user = await userByEmail(email)
        // Timestamp columns are stored as unix seconds.
        await db
          .update(schema.pomodoroCycles)
          .set({
            completedAt: sql`${schema.pomodoroCycles.completedAt} - ${seconds}`,
            createdAt: sql`${schema.pomodoroCycles.createdAt} - ${seconds}`,
          })
          .where(eq(schema.pomodoroCycles.userId, user.id))
        await db
          .update(schema.pokemonCatches)
          .set({ caughtAt: sql`${schema.pokemonCatches.caughtAt} - ${seconds}` })
          .where(eq(schema.pokemonCatches.userId, user.id))
        return json({ ok: true })
      },
    },

    /** Phase rows recorded for a user, oldest first. */
    '/phases/list': {
      GET: async (req) => {
        const email = new URL(req.url).searchParams.get('email') ?? ''
        const user = await userByEmail(email)
        const rows = await db
          .select()
          .from(schema.pomodoroCycles)
          .where(eq(schema.pomodoroCycles.userId, user.id))
          .orderBy(schema.pomodoroCycles.createdAt)
        return json(rows)
      },
    },

    /** The account's synced timer state (as PUT to /api/timer-state), or null. */
    '/timer-state': {
      GET: async (req) => {
        const email = new URL(req.url).searchParams.get('email') ?? ''
        const user = await userByEmail(email)
        const [row] = await db
          .select()
          .from(schema.timerStates)
          .where(eq(schema.timerStates.userId, user.id))
          .limit(1)
        return json({ state: row ? JSON.parse(row.state) : null })
      },
    },

    '/users/exists': {
      GET: async (req) => {
        const email = new URL(req.url).searchParams.get('email') ?? ''
        const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email)).limit(1)
        return json({ exists: !!user })
      },
    },
  },
  fetch: () => json({ error: 'not found' }, 404),
})

await import('@/server/index')

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set for the e2e server`)
  return value
}
