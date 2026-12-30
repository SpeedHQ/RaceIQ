import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { m } from "@raceiq/client-platform/messages";
import type { CountedLaps } from "./review-laps";

function classificationText(classification: LapMeta["classification"]): string {
  switch (classification) {
    case "out_lap": return m.sessions_lap_classification_out_lap();
    case "in_lap": return m.sessions_lap_classification_in_lap();
    case "grid_start": return m.sessions_lap_classification_grid_start();
    case "caution": return m.sessions_lap_classification_caution();
    case "reset": return m.sessions_lap_classification_reset();
    default: return m.sessions_lap_classification_pit_lap();
  }
}

/** Why a lap does not count, or its gap to the best lap. */
export function lapNote(lap: LapMeta, { best, reasonById }: CountedLaps): string {
  const reason = reasonById.get(lap.id);
  if (reason === "manual") return m.review_lap_excluded();
  if (reason === "invalid") return m.review_invalid_lap();
  if (reason === "non-pace" || reason === "pit") return classificationText(lap.classification);
  if (!best) return "";
  if (lap.id === best.id) return m.review_best();
  const gap = lap.lapTime - best.lapTime;
  return `${gap < 0 ? "−" : "+"}${Math.abs(gap).toFixed(3)}`;
}
