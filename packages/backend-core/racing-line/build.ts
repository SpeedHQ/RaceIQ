import { createHash } from "node:crypto";
import { getTrackBoundariesById } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { selectEvaluationLaps } from "@raceiq/analysis-core/racing/laps/review-selection";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { getLapMetaForProfileScope, getLapsByIds } from "../db/lap-read-queries";
import { resolveLapSegments } from "../lap-analysis/insights";
import type { RacingLineBuildInput } from "./build-worker";
import { RACING_LINE_ALGORITHM_VERSION } from "./version";

const BASIS_LAP_CAP = 10;
const MIN_BASIS_LAPS = 2;
const MIN_FRAMES = 30;
const TRACK_LIMITS_REASON = "track limits";

export async function selectBasisLaps(gameId: GameId, trackId: string, carId: string): Promise<LapMeta[]> {
  const metas = await getLapMetaForProfileScope(gameId, carId, trackId);
  const eligible = metas.map((lap) => ({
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

/** Everything the solve needs, decoded on the main thread; or the final non-ready result when the key cannot be solved. */
export async function loadRacingLineBuildInput(gameId: GameId, trackId: string, basis: readonly LapMeta[], hash: string): Promise<RacingLineBuildInput | PersonalRacingLine> {
  const tooFew: PersonalRacingLine = { status: "insufficient-data", reason: "too-few-laps" };
  if (basis.length < MIN_BASIS_LAPS) return tooFew;
  const loaded = (await getLapsByIds(basis.map((lap) => lap.id))).filter((lap) => lap.telemetry.length >= MIN_FRAMES);
  if (loaded.length < MIN_BASIS_LAPS) return tooFew;
  const boundary = getTrackBoundariesById(trackId, gameId);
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
