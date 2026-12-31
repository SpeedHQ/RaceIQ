import { type EvaluationReason, selectEvaluationLaps } from "@raceiq/analysis-core/racing/laps/review-selection";
import type { ExperimentVersionSummary } from "@raceiq/shared/racing/experiments/summary";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

export interface LapRun {
  /** Null for laps recorded before runs had numbers. */
  number: number | null;
  laps: LapMeta[];
}

/** Laps in driving order, split into runs. Every test counts its runs from 1, so a number can come back in a later group. */
export function groupLapsByRun(laps: readonly LapMeta[]): LapRun[] {
  const unnumbered = laps.filter((lap) => lap.experimentOuting == null);
  const runs: LapRun[] = unnumbered.length > 0 ? [{ number: null, laps: unnumbered }] : [];
  for (const lap of laps) {
    if (lap.experimentOuting == null) continue;
    const current = runs.at(-1);
    if (current?.number === lap.experimentOuting && current.laps.at(-1)!.sessionId === lap.sessionId) current.laps.push(lap);
    else runs.push({ number: lap.experimentOuting, laps: [lap] });
  }
  return runs;
}

export const isManuallyExcluded = (lap: LapMeta) => lap.experimentExcluded === true && lap.experimentExcludedSource === "manual";

export interface CountedLaps {
  laps: LapMeta[];
  ids: ReadonlySet<number>;
  best: LapMeta | null;
  reasonById: ReadonlyMap<number, EvaluationReason>;
}

/** The laps a version is judged on. The server's list wins; until it arrives the same rule runs here. */
export function countedLaps(laps: LapMeta[], summary: ExperimentVersionSummary | undefined): CountedLaps {
  const { reasonById } = selectEvaluationLaps(laps);
  const listed = summary && new Set(summary.lapIds);
  const counted = laps.filter((lap) => {
    if (listed) return listed.has(lap.id);
    const reason = reasonById.get(lap.id);
    return !lap.experimentExcluded && (reason === "chosen" || reason === "slower-than-cap");
  });
  const best = counted.reduce<LapMeta | null>((fastest, lap) => (fastest == null || lap.lapTime < fastest.lapTime ? lap : fastest), null);
  return { laps: counted, ids: new Set(counted.map((lap) => lap.id)), best, reasonById };
}
