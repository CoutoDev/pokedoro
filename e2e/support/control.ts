import { expect } from '@playwright/test'

import { CONTROL_URL } from './env'

export type Phase = 'FOCUS' | 'SHORT_BREAK' | 'LONG_BREAK'

export type PhaseSeed = {
  phase: Phase
  outcome?: 'COMPLETED' | 'STOPPED'
  elapsedSeconds?: number
  /** Must be distinct per seed: timestamps are stored at 1-second precision. */
  endedAt: string
  speciesId?: number
  focusDuration?: number
  shortBreakDuration?: number
  longBreakDuration?: number
}

export type SeededUser = { id: string; email: string; token: string }

export type PhaseRow = {
  id: string
  phase: Phase
  outcome: 'COMPLETED' | 'STOPPED'
  elapsedSeconds: number
  focusDuration: number
}

async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`${CONTROL_URL}${path}`, {
    method: init?.method ?? (init?.body ? 'POST' : 'GET'),
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  })
  if (!res.ok) throw new Error(`control ${path} failed: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}

/** Unique per call, so parallel tests never share accounts or rate-limit buckets. */
export function uniqueEmail(prefix = 'trainer'): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}@e2e.test`
}

/** Test-only backdoor into the e2e server process (see e2e/support/server.ts). */
export const control = {
  createUser: (email = uniqueEmail()) => call<SeededUser>('/users', { body: { email } }),
  userExists: async (email: string) =>
    (await call<{ exists: boolean }>(`/users/exists?email=${encodeURIComponent(email)}`)).exists,
  createSession: (email: string) => call<SeededUser>('/sessions', { body: { email } }),
  revokeSessions:(email: string) => call('/sessions/revoke', { body: { email } }),
  expireSessions: (email: string) => call('/sessions/expire', { body: { email } }),
  expireOtps: (email: string) => call('/otp/expire', { body: { email } }),
  resetRateLimits: () => call('/rate-limits/reset', { method: 'POST' }),
  seedPhases: (email: string, phases: PhaseSeed[]) => call('/phases', { body: { email, phases } }),
  /** Ages the user's recorded phases/catches by `seconds` of server time (see server.ts). */
  backdatePhases: (email: string, seconds: number) => call('/phases/backdate', { body: { email, seconds } }),
  listPhases: (email: string) => call<PhaseRow[]>(`/phases/list?email=${encodeURIComponent(email)}`),
  timerState: async (email: string) =>
    (await call<{ state: Record<string, unknown> | null }>(`/timer-state?email=${encodeURIComponent(email)}`)).state,

  /** Latest OTP code the server "emailed" to `email`, polling until one arrives. */
  async otpFor(email: string, { previous }: { previous?: string } = {}): Promise<string> {
    let code = ''
    await expect
      .poll(
        async () => {
          const res = await fetch(`${CONTROL_URL}/otp?email=${encodeURIComponent(email)}`)
          code = res.ok ? ((await res.json()) as { code: string }).code : ''
          return code !== '' && code !== previous
        },
        { message: `OTP for ${email}`, timeout: 5_000 },
      )
      .toBe(true)
    return code
  },
}
