import { createHash } from "node:crypto";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { selectEvaluationLaps, type EvaluableLap } from "@raceiq/analysis-core/racing/laps/review-selection";
import { getTuneAssignment } from "@raceiq/db/tune-queries";
import type { PersonalRacingLine, RacingLineBasisScope } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { getLapMetaForProfileScope, getLapsByIds } from "../db/lap-read-queries";
import { resolveLapSegments } from "../lap-analysis/insights";
import type { RacingLineBuildInput } from "./solve";
import { RACING_LINE_ALGORITHM_VERSION } from "./version";

const BASIS_LAP_CAP = 10;
const BASIS_PACE_CUTOFF = 1.07;
const MIN_BASIS_LAPS = 2;
const MIN_FRAMES = 30;
const TRACK_LIMITS_REASON = "track limits";
const TOO_FEW_LAPS: PersonalRacingLine = { status: "insufficient-data", reason: "too-few-laps" };

export interface BasisLap extends EvaluableLap {
  tuneId?: number | null;
  carSetup?: string | null;
}

export interface BasisSelection<T extends BasisLap = BasisLap> {
  laps: T[];
  scope: RacingLineBasisScope;
}

interface EvaluatedBasisLap<T extends BasisLap> extends EvaluableLap {
  lap: T;
}

function paceCut<T extends BasisLap>(entries: readonly EvaluatedBasisLap<T>[]): EvaluatedBasisLap<T>[] {
  if (entries.length === 0) return [];
  let fastest = Infinity;
  let fastestClean = Infinity;
  for (const entry of entries) {
    fastest = Math.min(fastest, entry.lapTime);
    if (entry.lap.isValid === true) fastestClean = Math.min(fastestClean, entry.lapTime);
  }
  // A clean lap off the pace of the track-limits laps is a slow lap, not a reference: it would admit every lap up to 7% behind it.
  const reference = fastestClean <= fastest * BASIS_PACE_CUTOFF ? fastestClean : fastest;
  const cutoff = reference * BASIS_PACE_CUTOFF;
  return entries.filter((entry) => entry.lapTime <= cutoff);
}

function toBasisSelection<T extends BasisLap>(entries: readonly EvaluatedBasisLap<T>[], scope: RacingLineBasisScope): BasisSelection<T> {
  return { laps: entries.slice(0, BASIS_LAP_CAP).map((entry) => entry.lap), scope };
}

export async function selectBasisLaps(gameId: GameId, trackId: string, carId: string): Promise<BasisSelection<LapMeta>> {
  const [laps, assignment] = await Promise.all([
    getLapMetaForProfileScope(gameId, carId, trackId),
    getTuneAssignment(gameId, carId, trackId),
  ]);
  return chooseBasisLaps(laps, assignment?.tuneId ?? null);
}

export function chooseBasisLaps<T extends BasisLap>(laps: readonly T[], assignedTuneId: number | null): BasisSelection<T> {
  const eligible = laps.map((lap): EvaluatedBasisLap<T> => ({
    lap,
    id: lap.id,
    lapTime: lap.lapTime,
    classification: lap.classification,
    invalidReason: lap.invalidReason,
    isValid: lap.isValid || lap.invalidReason === TRACK_LIMITS_REASON,
    experimentExcluded: lap.experimentExcludedSource === "manual" && lap.experimentExcluded === true,
    experimentExcludedSource: lap.experimentExcludedSource === "manual" ? "manual" : null,
  }));
  const candidates = selectEvaluationLaps(eligible, eligible.length).chosen;

  if (assignedTuneId != null) {
    const tuneBasis = paceCut(candidates.filter((entry) => entry.lap.tuneId === assignedTuneId));
    if (tuneBasis.length >= MIN_BASIS_LAPS) return toBasisSelection(tuneBasis, "tune");
  }

  let latestSetup: string | undefined;
  let latestSetupLapId = -Infinity;
  for (const entry of candidates) {
    if (typeof entry.lap.carSetup === "string" && entry.lap.id > latestSetupLapId) {
      latestSetup = entry.lap.carSetup;
      latestSetupLapId = entry.lap.id;
    }
  }
  if (latestSetup !== undefined) {
    const setupBasis = paceCut(candidates.filter((entry) => entry.lap.carSetup === latestSetup));
    if (setupBasis.length >= MIN_BASIS_LAPS) return toBasisSelection(setupBasis, "setup");
  }

  return toBasisSelection(paceCut(candidates), "car");
}

export function lapSetHash(
  laps: readonly Pick<LapMeta, "id" | "lapTime" | "parserVersion" | "derivationVersion" | "catalogHash">[],
  scope: RacingLineBasisScope,
): string {
  const rows = [
    scope,
    ...[...laps]
      .sort((a, b) => a.id - b.id)
      .map((lap) => `${lap.id}:${lap.lapTime.toFixed(3)}:${lap.parserVersion ?? ""}:${lap.derivationVersion ?? ""}:${lap.catalogHash ?? ""}`),
  ];
  return createHash("sha1").update(rows.join("|")).digest("hex").slice(0, 16);
}

/** Everything the solve needs; or the final non-ready result when the key cannot be solved. */
export async function loadRacingLineBuildInput(
  gameId: GameId,
  trackId: string,
  lapIds: readonly number[],
  hash: string,
  scope: RacingLineBasisScope,
): Promise<RacingLineBuildInput | PersonalRacingLine> {
  if (lapIds.length < MIN_BASIS_LAPS) return TOO_FEW_LAPS;
  return racingLineBuildInputFromLaps(gameId, trackId, await getLapsByIds([...lapIds]), hash, scope);
}

export function racingLineBuildInputFromLaps(
  gameId: GameId,
  trackId: string,
  laps: readonly { id: number; telemetry: TelemetryPacket[] }[],
  hash: string,
  scope: RacingLineBasisScope,
): RacingLineBuildInput | PersonalRacingLine {
  const loaded = laps.filter((lap) => lap.telemetry.length >= MIN_FRAMES);
  if (loaded.length < MIN_BASIS_LAPS) return TOO_FEW_LAPS;
  const boundary = tryGetServerGame(gameId)?.trackGeometry?.boundaries(trackId);
  if (!boundary) return { status: "unavailable", reason: "no-track-boundaries" };
  return {
    gameId,
    lapIds: loaded.map((lap) => lap.id),
    lapSetHash: hash,
    basisScope: scope,
    algorithmVersion: RACING_LINE_ALGORITHM_VERSION,
    telemetry: loaded.map((lap) => lap.telemetry),
    leftEdge: boundary.leftEdge,
    rightEdge: boundary.rightEdge,
    pitLane: boundary.pitLane,
    segments: resolveLapSegments(gameId, trackId),
  };
}
