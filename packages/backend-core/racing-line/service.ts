import { getRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import type { GameId } from "@raceiq/shared/games/ids";
import {
  PersonalRacingLineSchema,
  RACING_LINE_GAMES,
  type LapRacingLineComparison,
  type PersonalRacingLine,
} from "@raceiq/shared/racing/tracks/racing-line-contract";
import { getLapById, type LapWithTelemetry } from "../db/lap-read-queries";
import { lapSetHash, selectBasisLaps } from "./build";
import { compareLapToLine } from "./compare";
import { RACING_LINE_ALGORITHM_VERSION } from "./version";
import { enqueueRacingLineBuild, isRacingLineBuildFailing } from "./worker";

const RETRY_AFTER_MS = 1500;

/** `status` is the HTTP status the route should answer with. */
export class RacingLineRequestError extends Error {
  readonly status: 404 | 409;
  constructor(status: 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

function supportsRacingLine(gameId: string): boolean {
  return (RACING_LINE_GAMES as readonly string[]).includes(gameId);
}

function parseReadyLine(payload: string): PersonalRacingLine | null {
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return null;
  }
  const parsed = PersonalRacingLineSchema.safeParse(json);
  return parsed.success && parsed.data.status !== "computing" ? parsed.data : null;
}

export async function getPersonalRacingLine(gameId: GameId, trackId: string, carId: string): Promise<PersonalRacingLine> {
  if (!supportsRacingLine(gameId)) return { status: "unavailable", reason: "unsupported-game" };
  const basis = await selectBasisLaps(gameId, trackId, carId);
  if (basis.length < 2) return { status: "insufficient-data", reason: "too-few-laps" };
  const hash = lapSetHash(basis);
  const row = await getRacingLineCache(gameId, trackId, carId);
  if (row && row.lapSetHash === hash && row.algorithmVersion === RACING_LINE_ALGORITHM_VERSION) {
    const line = parseReadyLine(row.payload);
    if (line) return line;
  }
  if (isRacingLineBuildFailing(gameId, trackId, carId)) throw new Error("Racing line build failed");
  enqueueRacingLineBuild(gameId, trackId, carId);
  return { status: "computing", retryAfterMs: RETRY_AFTER_MS };
}

async function loadLapForComparison(lapId: number, gameId: GameId) {
  const lap = await getLapById(lapId);
  if (!lap) throw new RacingLineRequestError(404, "Lap not found");
  if (lap.gameId !== gameId) throw new RacingLineRequestError(409, "Lap belongs to a different game");
  return lap;
}

function compareLap(lap: LapWithTelemetry, gameId: GameId, line: PersonalRacingLine): LapRacingLineComparison {
  if (line.status !== "ready") return line;
  const comparison = compareLapToLine(line, { gameId, trackId: String(lap.trackId), telemetry: lap.telemetry });
  return { status: "ready", basisLapSetHash: line.basis.lapSetHash, ...comparison };
}

export async function compareLapToRacingLine(lapId: number, gameId: GameId): Promise<LapRacingLineComparison> {
  const lap = await loadLapForComparison(lapId, gameId);
  return compareLap(lap, gameId, await getPersonalRacingLine(gameId, String(lap.trackId), String(lap.carId)));
}

/** Compares against the cached line only; never enqueues a build. */
export async function compareLapToCachedRacingLine(lapId: number, gameId: GameId): Promise<LapRacingLineComparison> {
  const lap = await loadLapForComparison(lapId, gameId);
  if (!supportsRacingLine(gameId)) return { status: "unavailable", reason: "unsupported-game" };
  const row = await getRacingLineCache(gameId, String(lap.trackId), String(lap.carId));
  const line = row && row.algorithmVersion === RACING_LINE_ALGORITHM_VERSION ? parseReadyLine(row.payload) : null;
  return line ? compareLap(lap, gameId, line) : { status: "computing", retryAfterMs: RETRY_AFTER_MS };
}
