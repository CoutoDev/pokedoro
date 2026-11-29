import type { pomodoroCycles } from '@/server/db/schema'
import { plannedSeconds } from '@/server/lib/plannedSeconds'
import { outcomeSchema, type PhaseRecord } from '@/shared/schemas/cycleStats'

type CycleRow = typeof pomodoroCycles.$inferSelect

/** Maps a stored phase row (plus its catch, if any) to the shared `PhaseRecord` shape. */
export function toPhaseRecord(cycle: CycleRow, speciesId: number | null): PhaseRecord {
  return {
    cycleId: cycle.id,
    phase: cycle.phase as PhaseRecord['phase'],
    outcome: outcomeSchema.catch('COMPLETED').parse(cycle.outcome),
    plannedSeconds: plannedSeconds(cycle as Parameters<typeof plannedSeconds>[0]),
    elapsedSeconds: cycle.elapsedSeconds,
    endedAt: cycle.completedAt.toISOString(),
    speciesId,
  }
}
