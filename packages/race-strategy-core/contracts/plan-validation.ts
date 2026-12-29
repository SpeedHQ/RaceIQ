import { estimateRaceLaps, type RacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";

export function validStintFuel(draft: Pick<RacePlanInput, "fuelUnit">, startFuel: number | null) {
  return startFuel == null || Number.isFinite(startFuel) && startFuel >= 0 && (draft.fuelUnit !== "tankFraction" || startFuel <= 1);
}

export function validStints(draft: Pick<RacePlanInput, "fuelUnit" | "totalLaps" | "stints">) {
  return draft.stints.length > 0 && draft.stints.length <= 100 &&
    draft.stints.every((stint, index) => Number.isInteger(stint.endLap) && stint.endLap > (draft.stints[index - 1]?.endLap ?? 0) && stint.endLap <= draft.totalLaps && validStintFuel(draft, stint.startFuel)) &&
    draft.stints.at(-1)?.endLap === draft.totalLaps && draft.stints.every((stint) => (stint.sourceSessionId == null) === (stint.sourceStintId == null));
}

export function validRaceLength(draft: Pick<RacePlanInput, "raceLength" | "totalLaps">) {
  if (draft.raceLength?.mode === "time" && estimateRaceLaps(draft.raceLength.durationSeconds, draft.raceLength.averageLapSeconds) !== draft.totalLaps) return false;
  return draft.totalLaps >= 1 && draft.totalLaps <= 10_000 && Number.isInteger(draft.totalLaps);
}

export function validDraft(draft: RacePlanInput) {
  const name = draft.name.trim();
  return validRaceLength(draft) && name.length > 0 && name.length <= 120 && draft.carId.trim().length > 0 && draft.trackId.trim().length > 0 &&
    validStints(draft) && (draft.gameId !== "fm-2023" || draft.pi != null);
}
