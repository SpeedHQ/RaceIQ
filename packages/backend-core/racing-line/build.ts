import { createHash } from "node:crypto";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { selectEvaluationLaps, type EvaluableLap } from "@raceiq/analysis-core/racing/laps/review-selection";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { getLapMetaForProfileScope, getLapsByIds } from "../db/lap-read-queries";
import { resolveLapSegments } from "../lap-analysis/insights";
import type { RacingLineBuildInput } from "./solve";
import { RACING_LINE_ALGORITHM_VERSION } from "./version";

const BASIS_LAP_CAP = 10;
const MIN_BASIS_LAPS = 2;
const MIN_FRAMES = 30;
const TRACK_LIMITS_REASON = "track limits";
const TOO_FEW_LAPS: PersonalRacingLine = { status: "insufficient-data", reason: "too-few-laps" };

export async function selectBasisLaps(gameId: GameId, trackId: string, carId: string): Promise<LapMeta[]> {
  return chooseBasisLaps(await getLapMetaForProfileScope(gameId, carId, trackId));
}

export function chooseBasisLaps<T extends EvaluableLap>(laps: readonly T[]): T[] {
  const eligible = laps.map((lap) => ({
    lap,
    id: lap.id,
    lapTime: lap.lapTime,
    classification: lap.classification,
    invalidReason: lap.invalidReason,
    isValid: lap.isValid || lap.invalidReason === TRACK_LIMITS_REASON,
    experimentExcluded: lap.experimentExcludedSource === "manual" && lap.experimentExcluded,
    experimentExcludedSource: lap.experimentExcludedSource === "manual" ? ("manual" as const) : null,
  }));
  return selectEvaluationLaps(eligible, BASIS_LAP_CAP).chosen.map((entry) => entry.lap);
}

export function lapSetHash(laps: readonly LapMeta[]): string {
  const rows = [...laps]
    .sort((a, b) => a.id - b.id)
    .map((lap) => `${lap.id}:${lap.lapTime.toFixed(3)}:${lap.parserVersion ?? ""}:${lap.derivationVersion ?? ""}:${lap.catalogHash ?? ""}`);
  return createHash("sha1").update(rows.join("|")).digest("hex").slice(0, 16);
}

/** Everything the solve needs; or the final non-ready result when the key cannot be solved. */
export async function loadRacingLineBuildInput(gameId: GameId, trackId: string, lapIds: readonly number[], hash: string): Promise<RacingLineBuildInput | PersonalRacingLine> {
  if (lapIds.length < MIN_BASIS_LAPS) return TOO_FEW_LAPS;
  return racingLineBuildInputFromLaps(gameId, trackId, await getLapsByIds([...lapIds]), hash);
}

export function racingLineBuildInputFromLaps(
  gameId: GameId,
  trackId: string,
  laps: readonly { id: number; telemetry: TelemetryPacket[] }[],
  hash: string,
): RacingLineBuildInput | PersonalRacingLine {
  const loaded = laps.filter((lap) => lap.telemetry.length >= MIN_FRAMES);
  if (loaded.length < MIN_BASIS_LAPS) return TOO_FEW_LAPS;
  const boundary = tryGetServerGame(gameId)?.trackGeometry?.boundaries(trackId);
  if (!boundary) return { status: "unavailable", reason: "no-track-boundaries" };
  return {
    gameId,
    lapIds: loaded.map((lap) => lap.id),
    lapSetHash: hash,
    algorithmVersion: RACING_LINE_ALGORITHM_VERSION,
    telemetry: loaded.map((lap) => lap.telemetry),
    leftEdge: boundary.leftEdge,
    rightEdge: boundary.rightEdge,
    pitLane: boundary.pitLane,
    segments: resolveLapSegments(gameId, trackId),
  };
}
