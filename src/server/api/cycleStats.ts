import { eq } from 'drizzle-orm'

import { db } from '@/server/db/client'
import { pokemonCatches, pomodoroCycles } from '@/server/db/schema'
import { toPhaseRecord } from '@/server/lib/phaseRecord'
import { getSessionUser, parseSessionCookie } from '@/server/lib/session'
import { cycleStatsResponseSchema } from '@/shared/schemas/cycleStats'
import { computeStats } from '@/shared/stats/computeStats'
import { groupIntoSets } from '@/shared/stats/groupIntoSets'

/** How many of the most recent sets are returned with the aggregates. */
const RECENT_SETS = 20

export async function getCycleStats(req: Request): Promise<Response> {
  const user = await getSessionUser(parseSessionCookie(req.headers.get('cookie')))
  if (!user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // LEFT JOIN: stopped phases have no catch row.
  const rows = await db
    .select({
      cycle: pomodoroCycles,
      speciesId: pokemonCatches.speciesId,
    })
    .from(pomodoroCycles)
    .leftJoin(pokemonCatches, eq(pokemonCatches.cycleId, pomodoroCycles.id))
    .where(eq(pomodoroCycles.userId, user.id))

  const records = rows.map(({ cycle, speciesId }) => toPhaseRecord(cycle, speciesId))

  const parsed = cycleStatsResponseSchema.safeParse({
    stats: computeStats(records),
    sets: groupIntoSets(records).slice(-RECENT_SETS).reverse(),
  })

  if (!parsed.success) {
    console.error('Failed to validate cycle stats response:', parsed.error)
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }

  return Response.json(parsed.data)
}
