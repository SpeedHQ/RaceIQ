import type { LapMeta } from "../sessions/types";

export interface PracticeReferenceCatalog {
  scope: "local";
  targetSeconds: number | null;
  tolerancePercent: number;
  personalBest: LapMeta | null;
  nextStep: LapMeta | null;
  fastest: LapMeta | null;
  candidates: LapMeta[];
}

function hasReadyRecording(lap: LapMeta): boolean {
  const hasSource = lap.telemetryAvailable === true || lap.standaloneCaptureReady === true;
  return lap.processing.state === "ready" && hasSource && (lap.rawFrameCount == null || lap.rawFrameCount > 0);
}

function isEligiblePaceLap(lap: LapMeta): boolean {
  const isPace = lap.isValid && lap.classification === "pace" && !lap.experimentExcluded;
  return isPace && Number.isFinite(lap.lapTime) && lap.lapTime > 0 && hasReadyRecording(lap);
}

/** Candidates are real laps already qualified for the requested scope. */
export function rankNextPracticeReferences(candidates: readonly LapMeta[], bestTime: number, tolerancePercent: number): LapMeta[] {
  const target = bestTime * 0.996;
  const tolerance = bestTime * tolerancePercent / 100 + 1e-9;
  return candidates
    .filter((lap) => lap.lapTime < bestTime && Math.abs(lap.lapTime - target) <= tolerance)
    .sort((a, b) => Math.abs(a.lapTime - target) - Math.abs(b.lapTime - target) || a.lapTime - b.lapTime || b.id - a.id);
}

export function selectNextPracticeReference(candidates: readonly LapMeta[], bestTime: number, tolerancePercent: number): LapMeta | null {
  return rankNextPracticeReferences(candidates, bestTime, tolerancePercent)[0] ?? null;
}

/** Select only real, independently replayable laps for a strictly matched car and layout. */
export function selectPracticeReferences(laps: readonly LapMeta[], gameId: string, trackId: string, carId: string, tolerancePercent = 0.2): PracticeReferenceCatalog {
  const tolerance = Number.isFinite(tolerancePercent) ? Math.min(10, Math.max(0, tolerancePercent)) : 0.2;
  const candidates = laps.filter((lap) => lap.gameId === gameId && lap.trackId === trackId && lap.carId === carId && isEligiblePaceLap(lap))
    .sort((a, b) => a.lapTime - b.lapTime || b.id - a.id);
  const personalBest = candidates.find((lap) => lap.ownership === "mine") ?? null;
  const fastest = candidates[0] ?? null;
  const targetSeconds = personalBest ? personalBest.lapTime * 0.996 : null;
  const nextStep = personalBest ? selectNextPracticeReference(candidates, personalBest.lapTime, tolerance) : null;
  return { scope: "local", targetSeconds, tolerancePercent: tolerance, personalBest, nextStep, fastest, candidates };
}
