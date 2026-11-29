import { z } from 'zod'

import { verifyOtpAndSignIn } from '@/server/auth/service'
import { OTP_LENGTH } from '@/server/lib/otp'
import { rejectCrossSiteJsonRequest } from '@/server/lib/csrf'
import { consumeRateLimit, getClientIp, type IpSource } from '@/server/lib/rateLimit'

const bodySchema = z.object({
  email: z.email().max(254),
  code: z.string().length(OTP_LENGTH),
})

// Per-OTP attempts are already capped (see the atomic claim in
// server/auth/service.ts); this per-IP cap additionally stops one client
// from grinding through many different emails/fresh codes to route around
// that per-row limit.
const IP_RATE_LIMIT = { max: 30, windowMs: 10 * 60 * 1000 }

// Per-email caps close the gap the per-IP cap leaves: an attacker spread
// over many IPs could otherwise keep guessing one account's codes forever
// (5 attempts per code x 3 codes per 10 minutes). These bound the guesses
// the server ever evaluates for one email to 30/day — about a 1% chance of
// hitting a 6-digit code in a year of sustained effort.
//
// Trade-off: anyone who knows an email can burn these caps and block that
// person's *sign-in* until the window resets (existing sessions keep
// working). The daily window is only consumed by attempts the hourly cap
// let through, so it counts real guesses, not refused requests.
export const EMAIL_HOURLY_LIMIT = { max: 10, windowMs: 60 * 60 * 1000 }
export const EMAIL_DAILY_LIMIT = { max: 30, windowMs: 24 * 60 * 60 * 1000 }

const TOO_MANY_REQUESTS = 'Too many requests, please try again later'

function tooManyRequests(retryAfterMs?: number): Response {
  const headers = retryAfterMs ? { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) } : undefined
  return Response.json({ error: TOO_MANY_REQUESTS }, { status: 429, headers })
}

/** Consumes the per-email caps in order, stopping at the first one that refuses. */
function consumeEmailLimits(email: string) {
  for (const [window, limit] of [['hour', EMAIL_HOURLY_LIMIT], ['day', EMAIL_DAILY_LIMIT]] as const) {
    const result = consumeRateLimit(`otp-verify:email:${window}:${email}`, limit.max, limit.windowMs)
    if (!result.allowed) return result
  }

  return { allowed: true, retryAfterMs: 0 }
}

export async function verifyOtp(req: Request, server?: IpSource): Promise<Response> {
  const rejected = rejectCrossSiteJsonRequest(req)
  if (rejected) return rejected

  const parsed = bodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return Response.json({ error: 'Invalid request' }, { status: 400 })
  }

  const ip = getClientIp(req, server)
  const ipLimit = consumeRateLimit(`otp-verify:ip:${ip}`, IP_RATE_LIMIT.max, IP_RATE_LIMIT.windowMs)
  if (!ipLimit.allowed) {
    return tooManyRequests()
  }

  const email = parsed.data.email.toLowerCase().trim()
  const emailLimit = consumeEmailLimits(email)
  if (!emailLimit.allowed) {
    return tooManyRequests(emailLimit.retryAfterMs)
  }

  const outcome = await verifyOtpAndSignIn(email, parsed.data.code)

  switch (outcome.status) {
    case 'expired_or_not_found':
      return Response.json({ error: 'Code expired or not found' }, { status: 400 })
    case 'too_many_attempts':
      return Response.json({ error: 'Too many attempts' }, { status: 429 })
    case 'invalid_code':
      return Response.json({ error: 'Invalid code' }, { status: 400 })
    case 'user_creation_failed':
      return Response.json({ error: 'Could not create user' }, { status: 500 })
    case 'success':
      return Response.json({ user: outcome.user }, { headers: { 'Set-Cookie': outcome.cookie } })
  }
}
