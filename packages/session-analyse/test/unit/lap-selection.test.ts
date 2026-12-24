import { describe, expect, test } from "bun:test";
import { selectEvaluationLaps } from "@raceiq/analysis-core/racing/laps/review-selection";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { parseAnalyseLapIds } from "../../contracts/search";
import { resolveLapSelection, showsNoValidLaps } from "../../ui/lap-selection";

const processing = { state: "ready", stage: null, error: null } as const;
const lap = (id: number, lapNumber: number, classification: LapMeta["classification"]): LapMeta => ({
  id, sessionId: 1, lapNumber, lapTime: 70 + lapNumber, isValid: true,
  classification, createdAt: "2026-12-01T12:00:00Z", carId: "0", trackId: "0", processing,
});
// A race session with no pace laps: only the grid start and a caution lap.
const laps = [lap(11, 1, "grid_start"), lap(12, 2, "caution")];

describe("Analyse lap selection", () => {
  test("a session without pace laps shows the empty state until a lap is requested explicitly", () => {
    const evaluationLaps = selectEvaluationLaps(laps).chosen;
    expect(evaluationLaps).toEqual([]);
    expect(showsNoValidLaps(parseAnalyseLapIds(undefined), evaluationLaps)).toBe(true);
    expect(showsNoValidLaps(parseAnalyseLapIds("11"), evaluationLaps)).toBe(false);
  });

  test("an explicitly requested non-pace lap opens as the primary lap", () => {
    const selection = resolveLapSelection({
      laps, evaluationLaps: selectEvaluationLaps(laps).chosen, search: { laps: "11", primary: 11 }, stayOnSessionReview: true,
    });
    expect(selection.selectionInvalid).toBe(false);
    expect(selection.displayedLaps.map((candidate) => candidate.id)).toEqual([11]);
    expect(selection.primaryLap?.lapNumber).toBe(1);
  });

  test("a requested lap missing from the session is an invalid selection", () => {
    const selection = resolveLapSelection({
      laps, evaluationLaps: selectEvaluationLaps(laps).chosen, search: { laps: "11,99" }, stayOnSessionReview: true,
    });
    expect(selection.selectionInvalid).toBe(true);
    expect(selection.primaryLapId).toBe(0);
  });
});
