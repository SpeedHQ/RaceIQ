import type { GameId } from "@raceiq/shared/games/ids";
import { compoundLabel } from "@raceiq/client-platform/format/compound-label";
import { m } from "@raceiq/client-platform/messages";
import { usePaceEvidence } from "./race-plans";
import { plannerMessages, conditionLabel } from "./planner-messages";
import { formatLapSeconds } from "./strategy-format";

export function PaceEvidencePanel({ gameId, carId, trackId, pi }: { gameId: GameId; carId: string; trackId: string; pi: number | null }) {
  const pm = plannerMessages(m);
  const evidence = usePaceEvidence(gameId, carId, trackId, pi);
  if (!carId || !trackId) return null;
  return <section data-testid="pace-evidence" aria-label={pm.race_plan_pace_evidence()} className="min-w-0 space-y-2 rounded-xl border border-app-border bg-app-surface p-3 text-app-detail">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{pm.race_plan_pace_evidence()}</h3>
      {evidence.data?.backfill.pending ? <p role="status" className="text-app-compact text-status-warning">{pm.race_plan_pace_backfill({ pending: evidence.data.backfill.pending })}</p> : null}
    </div>
    {evidence.isPending && <p role="status" className="text-app-text-muted">{pm.race_plan_pace_loading()}</p>}
    {evidence.isError && <p role="alert" className="text-status-danger">{pm.race_plan_pace_error()}</p>}
    {evidence.data && <>
      {evidence.data.cells.length === 0
        ? <p className="text-app-text-muted">{pm.race_plan_pace_empty()}</p>
        : <ul className="grid gap-1 sm:grid-cols-2" data-testid="pace-evidence-cells">
          {evidence.data.cells.map((cell, index) => <li key={`${cell.compound ?? "unknown"}:${cell.wetness}:${index}`} className="break-words">
            {pm.race_plan_pace_cell({
              compound: `${compoundLabel(cell.compound, m)} (${cell.confidence === "measured" ? pm.race_plan_pace_confidence_measured() : pm.race_plan_pace_confidence_low()})`,
              conditions: conditionLabel(cell.wetness, pm),
              lap: formatLapSeconds(cell.baseLapSeconds),
            })}
          </li>)}
        </ul>}
      <p data-testid="pace-evidence-pit-time" className="text-app-compact text-app-text-muted">
        {evidence.data.pitTime.source === "measured" ? pm.race_plan_pace_pit_measured() : pm.race_plan_pace_pit_settings()}
      </p>
    </>}
  </section>;
}
