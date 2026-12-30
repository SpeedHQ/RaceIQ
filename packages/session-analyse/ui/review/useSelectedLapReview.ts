import { useSearch } from "@tanstack/react-router";
import { useMemo } from "react";
import { useAlignedTelemetry } from "@raceiq/client-platform/hooks/aligned-telemetry";
import type { LapReview } from "../useLapReview";
import { isManuallyExcluded } from "./review-laps";

/** The review with any lap of the version open, also one outside the evaluated laps. A lap that is gone or excluded gives way to the best one left. */
export function useSelectedLapReview(review: LapReview): LapReview {
  const { lap: requestedId } = useSearch({ strict: false }) as { lap?: number };
  const { laps, evaluationLaps, displayedLapIds } = review;
  const selectable = laps.filter((lap) => !isManuallyExcluded(lap));
  const focusLap = selectable.find((lap) => lap.id === requestedId) ?? evaluationLaps[0] ?? selectable[0] ?? laps[0];
  const separateId = focusLap && !displayedLapIds.includes(focusLap.id) ? focusLap.id : null;
  const separateIds = useMemo(() => (separateId == null ? [] : [separateId]), [separateId]);
  const separate = useAlignedTelemetry(separateIds, separateId == null ? null : { step: 1 });
  return { ...review, focusLap, aligned: separateId == null ? review.aligned : separate };
}
