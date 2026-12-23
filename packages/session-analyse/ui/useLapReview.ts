import { selectEvaluationLaps } from "@raceiq/analysis-core/racing/laps/review-selection";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useSearch } from "@tanstack/react-router";
import { useMemo } from "react";
import { useSessionAnalyseHost } from "./host";
import { resolveLapSelection } from "./lap-selection";

export interface LapReview {
  gameId: GameId;
  laps: LapMeta[];
  evaluationLaps: LapMeta[];
  displayedLaps: LapMeta[];
  displayedLapIds: number[];
  selectionInvalid: boolean;
  primaryLapId: number;
  focusLap: LapMeta | undefined;
  aligned: { data?: AlignedLapSet; isLoading: boolean; isError: boolean };
}

/** Resolves which laps a review shows and loads their aligned telemetry. Session reviews honour an explicit `laps` selection; experiment reviews focus one evaluated lap. */
export function useLapReview({ gameId, laps, mode }: { gameId: GameId; laps: LapMeta[]; mode: "session" | "experiment" }): LapReview {
  const { useAlignedTelemetry } = useSessionAnalyseHost();
  const search = useSearch({ strict: false }) as { lap?: number; laps?: string; primary?: number };
  const evaluationLaps = useMemo(() => selectEvaluationLaps(laps).chosen, [laps]);
  const { displayedLaps, selectionInvalid, primaryLapId, primaryLap } = resolveLapSelection({ laps, evaluationLaps, search, stayOnSessionReview: mode === "session" });
  const displayedLapIds = useMemo(() => displayedLaps.map((lap) => lap.id), [displayedLaps]);
  const aligned = useAlignedTelemetry(selectionInvalid ? [] : displayedLapIds, !selectionInvalid && displayedLapIds.length > 0 ? { step: 1 } : null);
  const focusLap = (mode === "experiment" ? displayedLaps.find((lap) => lap.id === search.lap) : undefined) ?? primaryLap;
  return { gameId, laps, evaluationLaps, displayedLaps, displayedLapIds, selectionInvalid, primaryLapId, focusLap, aligned };
}
